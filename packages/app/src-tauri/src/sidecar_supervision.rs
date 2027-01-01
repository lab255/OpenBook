use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::Serialize;

pub(crate) const MAX_RESPAWN_ATTEMPTS: u32 = 5;
pub(crate) const INITIAL_RESPAWN_BACKOFF: Duration = Duration::from_secs(1);
pub(crate) const HEALTHY_UPTIME: Duration = Duration::from_secs(60);
pub(crate) const STDERR_TAIL_LINES: usize = 20;
pub(crate) const IPC_CONNECT_FAILURE_THRESHOLD: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SidecarLifecycle {
    Dead,
    Respawning,
    Running,
}

/// Stable webview contract for both the `sidecar-state` event and the
/// `sidecar_state` command. BOOT-5/BOOT-8 consume these exact camelCase fields;
/// add fields compatibly, but do not rename them or change their value types.
/// `running` means "process spawned", not "socket accepting"; consumers must not
/// gate IPC readiness on it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SidecarStatePayload {
    pub(crate) state: SidecarLifecycle,
    /// Automatic retry attempts consumed in the current crash burst (0..=5).
    pub(crate) attempts: u32,
    pub(crate) last_exit_code: Option<i32>,
    /// At most the last 20 complete stderr lines from the most recent death.
    pub(crate) last_stderr_tail: Vec<String>,
    /// The port another program holds, when that is why the most recent start failed.
    pub(crate) port_taken: Option<u16>,
    /// Whether this process generation has accepted a host socket connection.
    pub(crate) socket_ready: bool,
}

/// How the app identifies itself to one server start. A new start gets a new secret, so
/// this is read again for every connection and never kept.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct ServerKey {
    generation: u64,
    pub(crate) secret: String,
}

/// The line the server prints once it is listening (see `runCli` in `packages/server`).
pub(crate) fn is_ready_line(line: &str) -> bool {
    line.starts_with("OPENBOOK_READY ")
}

/// The port in the line the server prints when another program holds it (see `runCli`).
fn port_taken_line(line: &str) -> Option<u16> {
    line.strip_prefix("OPENBOOK_PORT_TAKEN ")?.trim_end().parse().ok()
}

/// What one server start printed on stderr: the last lines, and what it said about its
/// port. The runtime's own error follows that line and can push it out of the tail.
#[derive(Default)]
pub(crate) struct ErrorOutput {
    tail: VecDeque<String>,
    port_taken: Option<u16>,
}

impl ErrorOutput {
    pub(crate) fn push(&mut self, line: &str) {
        self.port_taken = self.port_taken.or_else(|| port_taken_line(line));
        if self.tail.len() == STDERR_TAIL_LINES {
            self.tail.pop_front();
        }
        self.tail.push_back(line.chars().take(2048).collect());
    }

    pub(crate) fn tail(&self) -> impl ExactSizeIterator<Item = &String> {
        self.tail.iter()
    }
}

impl From<Vec<String>> for ErrorOutput {
    fn from(lines: Vec<String>) -> Self {
        let mut output = Self::default();
        lines.iter().for_each(|line| output.push(line));
        output
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FailureDecision {
    RetryAfter(Duration),
    Exhausted,
}

/// Pure sidecar lifecycle policy. Process spawning, timers, and Tauri events live
/// in `main.rs`; keeping all retry/generation decisions here makes crash-loop and
/// deliberate-stop behavior deterministic under unit tests.
pub(crate) struct SidecarSupervisor {
    generation: u64,
    running_since: Option<Instant>,
    consecutive_connect_failures: u32,
    generation_failed: bool,
    shutting_down: bool,
    /// The secret of the current server start; `None` while there is none.
    secret: Option<String>,
    /// The current server has printed its ready line.
    announced: bool,
    /// The key of the door to other computers, which follows each start like the secret.
    #[cfg(feature = "direct-door")]
    pub(crate) door: crate::direct::mark::KeyRelay,
    payload: SidecarStatePayload,
}

impl SidecarSupervisor {
    pub(crate) fn new(managed: bool) -> Self {
        Self {
            generation: 0,
            running_since: None,
            consecutive_connect_failures: 0,
            generation_failed: false,
            shutting_down: false,
            // A dev build uses an external server that shares no secret with it.
            secret: (!managed).then(String::new),
            announced: !managed,
            #[cfg(feature = "direct-door")]
            door: Default::default(),
            payload: SidecarStatePayload {
                // Dev builds use the external server and do not supervise a
                // bundled process, so they must not surface a false degraded state.
                state: if managed {
                    SidecarLifecycle::Respawning
                } else {
                    SidecarLifecycle::Running
                },
                attempts: 0,
                last_exit_code: None,
                last_stderr_tail: Vec::new(),
                port_taken: None,
                socket_ready: !managed,
            },
        }
    }

    pub(crate) fn snapshot(&self) -> SidecarStatePayload {
        self.payload.clone()
    }

    /// Give the server about to be started its secret.
    pub(crate) fn starting(&mut self, generation: u64, secret: String) {
        if !self.shutting_down && self.generation == generation && !self.generation_failed {
            self.secret = Some(secret);
            self.announced = false;
        }
    }

    /// The server of this start printed its ready line.
    pub(crate) fn announced(&mut self, generation: u64) {
        if self.generation == generation && !self.generation_failed && self.secret.is_some() {
            self.announced = true;
            #[cfg(feature = "direct-door")]
            self.door.ready();
        }
    }

    /// Whether a server that still can't be reached when the probe's time is up is to be
    /// ended. Never one that has said it is ready: it may be busy with the library folder.
    pub(crate) fn probe_expired(&self, generation: u64) -> bool {
        self.generation == generation && !self.announced
    }

    /// The key for talking to the server, or `None` when nothing may be sent. Only the
    /// server can answer on the private socket, so there a start is enough. On a port the
    /// app waits until its own server has said that it is the one listening.
    pub(crate) fn server_key(&self, private_socket: bool) -> Option<ServerKey> {
        if !private_socket && (!self.announced || self.shutting_down) {
            return None;
        }
        Some(ServerKey {
            generation: self.generation,
            secret: self.secret.clone()?,
        })
    }

    /// The server of this start has been given the door's key.
    #[cfg(feature = "direct-door")]
    pub(crate) fn door_key(&mut self, generation: u64, key: crate::direct::mark::DoorKey) {
        if !self.shutting_down && self.generation == generation && !self.generation_failed {
            self.door.handed_over(key);
        }
    }

    fn forget_server(&mut self) {
        self.secret = None;
        self.announced = false;
        #[cfg(feature = "direct-door")]
        self.door.gone();
    }

    /// Invalidate every prior process/timer and start an immediate, user- or
    /// configuration-requested launch with a fresh retry budget.
    pub(crate) fn begin_forced_respawn(&mut self) -> Option<(u64, SidecarStatePayload)> {
        if self.shutting_down {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        self.running_since = None;
        self.consecutive_connect_failures = 0;
        self.generation_failed = false;
        self.forget_server();
        self.payload.state = SidecarLifecycle::Respawning;
        self.payload.attempts = 0;
        self.payload.socket_ready = false;
        Some((self.generation, self.snapshot()))
    }

    /// Allocate a new process generation after the backoff for `expected_generation`.
    /// A deliberate replacement or shutdown invalidates the pending timer.
    pub(crate) fn begin_retry(&mut self, expected_generation: u64) -> Option<u64> {
        if self.shutting_down
            || self.generation != expected_generation
            || self.payload.state != SidecarLifecycle::Respawning
        {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        self.consecutive_connect_failures = 0;
        self.generation_failed = false;
        self.forget_server();
        Some(self.generation)
    }

    pub(crate) fn spawned(&mut self, generation: u64, now: Instant) -> Option<SidecarStatePayload> {
        if self.shutting_down || self.generation != generation {
            return None;
        }
        self.running_since = Some(now);
        self.consecutive_connect_failures = 0;
        self.generation_failed = false;
        self.payload.state = SidecarLifecycle::Running;
        self.payload.socket_ready = false;
        Some(self.snapshot())
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    /// Mark the socket accepting for this process generation. Successful IPC
    /// connections also flow here, resetting the request-level failure debounce.
    pub(crate) fn connected(&mut self, generation: u64) -> Option<SidecarStatePayload> {
        if self.shutting_down
            || self.generation != generation
            || self.payload.state != SidecarLifecycle::Running
            || self.generation_failed
        {
            return None;
        }
        self.consecutive_connect_failures = 0;
        if self.payload.socket_ready {
            return None;
        }
        self.payload.socket_ready = true;
        Some(self.snapshot())
    }

    /// Count one failed *request dial* (not each inner retry). Once the threshold
    /// is reached the caller should report this generation through `failed`.
    pub(crate) fn connect_failed(&mut self, generation: u64) -> bool {
        if self.shutting_down
            || self.generation != generation
            || self.payload.state != SidecarLifecycle::Running
            || !self.payload.socket_ready
            || self.generation_failed
        {
            return false;
        }
        self.consecutive_connect_failures = self.consecutive_connect_failures.saturating_add(1);
        self.consecutive_connect_failures >= IPC_CONNECT_FAILURE_THRESHOLD
    }

    /// Record either a child termination or an attempted launch that failed.
    /// Returns `None` for an obsolete generation, which is how deliberate stops
    /// are kept out of the automatic supervision loop.
    pub(crate) fn failed(
        &mut self,
        generation: u64,
        now: Instant,
        exit_code: Option<i32>,
        output: impl Into<ErrorOutput>,
    ) -> Option<(SidecarStatePayload, FailureDecision)> {
        if self.shutting_down || self.generation != generation || self.generation_failed {
            return None;
        }

        self.generation_failed = true;
        self.forget_server();
        self.consecutive_connect_failures = 0;

        if self
            .running_since
            .is_some_and(|started| now.saturating_duration_since(started) >= HEALTHY_UPTIME)
        {
            self.payload.attempts = 0;
        }
        self.running_since = None;
        self.payload.socket_ready = false;
        self.payload.last_exit_code = exit_code;
        let output = output.into();
        self.payload.port_taken = output.port_taken;
        self.payload.last_stderr_tail = output.tail.into();

        let decision = if self.payload.attempts < MAX_RESPAWN_ATTEMPTS {
            self.payload.attempts += 1;
            self.payload.state = SidecarLifecycle::Respawning;
            FailureDecision::RetryAfter(backoff_for_attempt(self.payload.attempts))
        } else {
            self.payload.state = SidecarLifecycle::Dead;
            FailureDecision::Exhausted
        };
        Some((self.snapshot(), decision))
    }

    /// Reset the burst only if this exact generation has remained healthy for the
    /// full window. Returns a payload only when the externally visible counter changes.
    pub(crate) fn mark_healthy(
        &mut self,
        generation: u64,
        now: Instant,
    ) -> Option<SidecarStatePayload> {
        if self.shutting_down
            || self.generation != generation
            || self.payload.state != SidecarLifecycle::Running
            || self.payload.attempts == 0
            || self
                .running_since
                .is_none_or(|started| now.saturating_duration_since(started) < HEALTHY_UPTIME)
        {
            return None;
        }
        self.payload.attempts = 0;
        Some(self.snapshot())
    }

    /// Invalidate the live receiver and all retry/healthy timers before the
    /// graceful BOOT-7 stop path signals the child.
    pub(crate) fn invalidate_for_shutdown(&mut self) {
        self.shutting_down = true;
        #[cfg(feature = "direct-door")]
        self.door.gone();
        self.running_since = None;
        self.payload.socket_ready = false;
        self.generation = self.generation.wrapping_add(1);
    }
}

fn backoff_for_attempt(attempt: u32) -> Duration {
    INITIAL_RESPAWN_BACKOFF * 2u32.pow(attempt.saturating_sub(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(supervisor: &mut SidecarSupervisor, now: Instant) -> u64 {
        let (generation, _) = supervisor.begin_forced_respawn().unwrap();
        supervisor.spawned(generation, now).unwrap();
        generation
    }

    #[cfg(feature = "direct-door")]
    #[test]
    fn the_doors_key_is_that_of_the_server_that_runs() {
        use crate::direct::mark::DoorKey;
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let key = supervisor.door.watch();
        let has_one = || key.borrow().is_some();

        let first = start(&mut supervisor, now);
        supervisor.starting(first, "s".into());
        supervisor.door_key(first, DoorKey::new().unwrap());
        assert!(!has_one(), "it isn't listening yet");
        supervisor.announced(first);
        assert!(has_one());
        supervisor.failed(first, now, Some(1), Vec::new()).unwrap();
        assert!(!has_one(), "it crashed");

        let second = supervisor.begin_retry(first).unwrap();
        supervisor.starting(second, "s".into());
        supervisor.door_key(first, DoorKey::new().unwrap());
        supervisor.announced(second);
        assert!(!has_one(), "a key of an earlier start is never used");

        let third = start(&mut supervisor, now);
        supervisor.starting(third, "s".into());
        supervisor.door_key(third, DoorKey::new().unwrap());
        supervisor.announced(third);
        assert!(has_one());
        let fourth = start(&mut supervisor, now);
        assert!(!has_one(), "it is being restarted");
        supervisor.starting(fourth, "s".into());
        supervisor.door_key(fourth, DoorKey::new().unwrap());
        supervisor.announced(fourth);
        supervisor.invalidate_for_shutdown();
        assert!(!has_one(), "the app is quitting");
    }

    #[test]
    fn crash_loop_doubles_backoff_and_stops_after_five_retries() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let mut generation = start(&mut supervisor, now);

        for (index, seconds) in [1, 2, 4, 8, 16].into_iter().enumerate() {
            let (payload, decision) = supervisor
                .failed(generation, now, Some(70 + index as i32), Vec::new())
                .unwrap();
            assert_eq!(payload.state, SidecarLifecycle::Respawning);
            assert_eq!(payload.attempts, index as u32 + 1);
            assert_eq!(
                decision,
                FailureDecision::RetryAfter(Duration::from_secs(seconds))
            );

            generation = supervisor.begin_retry(generation).unwrap();
            supervisor.spawned(generation, now).unwrap();
        }

        let (payload, decision) = supervisor
            .failed(generation, now, Some(99), vec!["final crash".into()])
            .unwrap();
        assert_eq!(decision, FailureDecision::Exhausted);
        assert_eq!(payload.state, SidecarLifecycle::Dead);
        assert_eq!(payload.attempts, MAX_RESPAWN_ATTEMPTS);
        assert_eq!(payload.last_exit_code, Some(99));
        assert_eq!(payload.last_stderr_tail, vec!["final crash"]);
    }

    #[test]
    fn healthy_uptime_resets_the_retry_burst() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        let (_, decision) = supervisor
            .failed(generation, now, Some(1), Vec::new())
            .unwrap();
        assert_eq!(
            decision,
            FailureDecision::RetryAfter(Duration::from_secs(1))
        );

        let generation = supervisor.begin_retry(generation).unwrap();
        supervisor.spawned(generation, now).unwrap();
        let healthy = supervisor
            .mark_healthy(generation, now + HEALTHY_UPTIME)
            .unwrap();
        assert_eq!(healthy.state, SidecarLifecycle::Running);
        assert_eq!(healthy.attempts, 0);

        let (payload, decision) = supervisor
            .failed(generation, now + HEALTHY_UPTIME, Some(2), Vec::new())
            .unwrap();
        assert_eq!(payload.attempts, 1);
        assert_eq!(
            decision,
            FailureDecision::RetryAfter(Duration::from_secs(1))
        );
    }

    #[test]
    fn deliberate_respawn_invalidates_the_old_termination_and_resets_the_bound() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let old_generation = start(&mut supervisor, now);
        supervisor
            .failed(old_generation, now, Some(1), Vec::new())
            .unwrap();

        let (new_generation, payload) = supervisor.begin_forced_respawn().unwrap();
        assert_ne!(new_generation, old_generation);
        assert_eq!(payload.state, SidecarLifecycle::Respawning);
        assert_eq!(payload.attempts, 0);
        assert!(supervisor
            .failed(old_generation, now, Some(0), vec!["expected".into()])
            .is_none());
    }

    #[test]
    fn shutdown_invalidates_terminations_and_pending_retries() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        supervisor
            .failed(generation, now, Some(1), Vec::new())
            .unwrap();

        supervisor.invalidate_for_shutdown();
        assert!(supervisor.begin_retry(generation).is_none());
        assert!(supervisor
            .failed(generation, now, Some(0), Vec::new())
            .is_none());
        assert!(supervisor.begin_forced_respawn().is_none());
    }

    const SOCKET: bool = true;
    const PORT: bool = false;

    fn secret(supervisor: &SidecarSupervisor, private_socket: bool) -> Option<String> {
        supervisor.server_key(private_socket).map(|key| key.secret)
    }

    #[test]
    fn nothing_is_sent_to_a_port_before_this_start_says_it_is_ready() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        assert!(secret(&supervisor, SOCKET).is_none());
        let (generation, _) = supervisor.begin_forced_respawn().unwrap();
        supervisor.announced(generation); // nothing was started yet
        supervisor.starting(generation, "one".into());
        supervisor.spawned(generation, now).unwrap();
        supervisor.connected(generation).unwrap(); // something accepts connections
        assert!(secret(&supervisor, PORT).is_none());
        assert_eq!(secret(&supervisor, SOCKET).as_deref(), Some("one"));

        supervisor.announced(generation.wrapping_sub(1)); // an earlier server
        assert!(secret(&supervisor, PORT).is_none());
        supervisor.announced(generation);
        assert_eq!(secret(&supervisor, PORT).as_deref(), Some("one"));
    }

    #[test]
    fn every_way_a_server_stops_ends_its_key_and_the_next_start_waits_again() {
        let now = Instant::now();
        let ready = |secret: &str| {
            let mut supervisor = SidecarSupervisor::new(true);
            let (generation, _) = supervisor.begin_forced_respawn().unwrap();
            supervisor.starting(generation, secret.into());
            supervisor.spawned(generation, now).unwrap();
            supervisor.announced(generation);
            (supervisor, generation)
        };

        // It died or stopped answering, and is retried.
        let (mut supervisor, old) = ready("one");
        supervisor.failed(old, now, Some(1), Vec::new()).unwrap();
        supervisor.announced(old); // a line still in the pipe
        assert!(secret(&supervisor, PORT).is_none() && secret(&supervisor, SOCKET).is_none());
        let next = supervisor.begin_retry(old).unwrap();
        supervisor.starting(old, "stale".into()); // an overtaken launch
        assert!(secret(&supervisor, SOCKET).is_none());
        supervisor.starting(next, "two".into());
        supervisor.announced(old);
        assert!(secret(&supervisor, PORT).is_none());
        supervisor.announced(next);
        assert_eq!(secret(&supervisor, PORT).as_deref(), Some("two"));

        // The app restarts it: a setting changed, or the person asked.
        let (mut supervisor, _) = ready("one");
        supervisor.begin_forced_respawn().unwrap();
        assert!(secret(&supervisor, PORT).is_none() && secret(&supervisor, SOCKET).is_none());

        // The app quits.
        let (mut supervisor, _) = ready("one");
        supervisor.invalidate_for_shutdown();
        assert!(secret(&supervisor, PORT).is_none());
    }

    #[test]
    fn only_the_servers_own_ready_line_counts() {
        assert!(is_ready_line("OPENBOOK_READY http://127.0.0.1:4319\r\n"));
        assert!(!is_ready_line("OpenBook server listening on http://127.0.0.1:4319"));
        assert!(!is_ready_line("page title: OPENBOOK_READY http://127.0.0.1:4319"));
        assert!(!is_ready_line("OPENBOOK_READYING"));
    }

    #[test]
    fn a_server_that_said_it_is_ready_is_never_ended_by_the_probe() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let (generation, _) = supervisor.begin_forced_respawn().unwrap();
        supervisor.starting(generation, "one".into());
        supervisor.spawned(generation, now).unwrap();
        assert!(supervisor.probe_expired(generation));
        assert!(!supervisor.probe_expired(generation.wrapping_sub(1)));
        supervisor.announced(generation);
        assert!(!supervisor.probe_expired(generation));
    }

    /// What the compiled server printed on stderr when another program held its port.
    const PORT_TAKEN_OUTPUT: &str = include_str!("fixtures/port-taken.stderr.txt");

    #[test]
    fn a_taken_port_is_remembered_although_later_lines_push_it_out_of_the_tail() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        let mut output = ErrorOutput::default();
        PORT_TAKEN_OUTPUT.lines().for_each(|line| output.push(line));
        assert!(!output.tail().any(|line| line.contains("OPENBOOK_PORT_TAKEN")));
        let (payload, _) = supervisor.failed(generation, now, Some(1), output).unwrap();
        assert_eq!(payload.port_taken, Some(4319));

        // The next start fails for another reason.
        let next = supervisor.begin_retry(generation).unwrap();
        supervisor.spawned(next, now).unwrap();
        let (payload, _) = supervisor.failed(next, now, Some(1), vec!["other".into()]).unwrap();
        assert_eq!(payload.port_taken, None);
    }

    #[test]
    fn only_the_servers_own_line_names_a_taken_port() {
        assert_eq!(port_taken_line("OPENBOOK_PORT_TAKEN 4319\r"), Some(4319));
        assert_eq!(port_taken_line("a page named OPENBOOK_PORT_TAKEN 4319"), None);
        assert_eq!(port_taken_line("OPENBOOK_PORT_TAKEN x"), None);
        assert_eq!(port_taken_line("OPENBOOK_PORT_TAKEN 70000"), None);
    }

    #[test]
    fn a_dev_build_talks_to_its_external_server_without_a_secret() {
        let supervisor = SidecarSupervisor::new(false);
        assert_eq!(secret(&supervisor, PORT).as_deref(), Some(""));
    }

    #[test]
    fn dead_state_can_be_restarted_with_a_fresh_bound() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let mut generation = start(&mut supervisor, now);
        for _ in 0..MAX_RESPAWN_ATTEMPTS {
            supervisor
                .failed(generation, now, Some(1), Vec::new())
                .unwrap();
            generation = supervisor.begin_retry(generation).unwrap();
            supervisor.spawned(generation, now).unwrap();
        }
        let (dead, _) = supervisor
            .failed(generation, now, Some(1), Vec::new())
            .unwrap();
        assert_eq!(dead.state, SidecarLifecycle::Dead);

        let (_, restarting) = supervisor.begin_forced_respawn().unwrap();
        assert_eq!(restarting.state, SidecarLifecycle::Respawning);
        assert_eq!(restarting.attempts, 0);
        assert!(!restarting.socket_ready);
    }

    #[test]
    fn socket_readiness_and_connect_failure_debounce_are_generation_guarded() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        assert!(!supervisor.snapshot().socket_ready);
        assert!(supervisor.connected(generation).unwrap().socket_ready);

        assert!(!supervisor.connect_failed(generation));
        assert!(!supervisor.connect_failed(generation));
        supervisor.connected(generation);
        assert!(!supervisor.connect_failed(generation));
        assert!(!supervisor.connect_failed(generation));
        assert!(supervisor.connect_failed(generation));

        let (payload, decision) = supervisor
            .failed(generation, now, None, vec!["socket unavailable".into()])
            .unwrap();
        assert_eq!(payload.state, SidecarLifecycle::Respawning);
        assert!(!payload.socket_ready);
        assert_eq!(
            decision,
            FailureDecision::RetryAfter(INITIAL_RESPAWN_BACKOFF)
        );
        assert!(!supervisor.connect_failed(generation));
        assert!(supervisor
            .failed(generation, now, None, Vec::new())
            .is_none());

        let next_generation = supervisor.begin_retry(generation).unwrap();
        supervisor.spawned(next_generation, now).unwrap();
        assert!(supervisor.connected(generation).is_none());
        assert!(!supervisor.connect_failed(generation));
    }

    #[test]
    fn startup_probe_failure_uses_the_normal_bounded_retry_transition() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        let (payload, decision) = supervisor
            .failed(
                generation,
                now,
                None,
                vec!["socket readiness deadline exceeded".into()],
            )
            .unwrap();
        assert_eq!(payload.attempts, 1);
        assert_eq!(payload.state, SidecarLifecycle::Respawning);
        assert!(!payload.socket_ready);
        assert_eq!(
            decision,
            FailureDecision::RetryAfter(INITIAL_RESPAWN_BACKOFF)
        );
    }

    #[test]
    fn stderr_diagnostics_keep_only_the_last_twenty_lines() {
        let now = Instant::now();
        let mut supervisor = SidecarSupervisor::new(true);
        let generation = start(&mut supervisor, now);
        let lines: Vec<_> = (0..25).map(|line| format!("line {line}")).collect();
        let (payload, _) = supervisor.failed(generation, now, None, lines).unwrap();
        assert_eq!(payload.last_stderr_tail.len(), STDERR_TAIL_LINES);
        assert_eq!(payload.last_stderr_tail.first().unwrap(), "line 5");
        assert_eq!(payload.last_stderr_tail.last().unwrap(), "line 24");
    }

    #[test]
    fn payload_serialization_matches_the_webview_contract() {
        let payload = SidecarStatePayload {
            state: SidecarLifecycle::Dead,
            attempts: 5,
            last_exit_code: Some(17),
            last_stderr_tail: vec!["fatal".into()],
            port_taken: Some(4319),
            socket_ready: false,
        };
        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            serde_json::json!({
                "state": "dead",
                "attempts": 5,
                "lastExitCode": 17,
                "lastStderrTail": ["fatal"],
                "portTaken": 4319,
                "socketReady": false,
            })
        );
    }
}
