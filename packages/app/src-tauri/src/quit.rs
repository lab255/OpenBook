//! One way out. Before the app quits or restarts, every window saves and says so; only then
//! does the server stop. A second window that closes does the same for itself. A window that
//! can't, or doesn't answer in time, comes back with a choice, so work is never lost silently
//! and the app can always be quit.
//!
//! The page's side is `saveBeforeLeaving` in `@book.dev/ui`: it gets `save-before-quit` with
//! a round number and answers through `quit_reply`.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

/// How long a save may take. The pages answer a little earlier by themselves.
const SAVE_LIMIT: Duration = Duration::from_secs(3);
/// The windows hide as soon as none has a question. A page that is slow to say so doesn't
/// hold that up for longer than this.
const HIDE_AFTER: Duration = Duration::from_millis(150);
/// How long a library's page may take to say that it goes.
#[cfg(target_os = "macos")]
const GOODBYE_LIMIT: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reply {
    /// A question is on screen. Wait as long as it takes, and don't hide it.
    Asking,
    Saving,
    Saved,
    /// The person chose to stay.
    Stay,
    Failed,
}

#[derive(Debug)]
enum Event {
    Reply(String, Reply),
    /// The window closed or its page reloaded: nothing is left there to save.
    Gone(String),
    /// Someone asked to leave again while this round is still going.
    Again,
}

/// What a round does to the world, so that tests can stand in for it.
trait Host {
    /// The windows that can save, as of now.
    fn windows(&self) -> BTreeSet<String>;
    fn ask(&self, window: &str);
    fn hide(&self);
    /// Brings the app back, or to the front, with the window that has the question.
    fn show(&self, window: &str);
    /// Blocks until the person chooses. `true` leaves without the unsaved work.
    fn leave_anyway(&self) -> bool;
}

/// How asking all windows once went.
enum Pass {
    Stay,
    /// Everyone is done. `asked`: someone answered a question in the meantime.
    Done { failed: BTreeSet<String>, asked: bool },
}

/// Runs one round and says whether to leave. While a question is on screen, the person can go
/// on working in the other windows, so after every answer all windows are asked again. That
/// ends: a page asks about the same thing only once per round, and a window that couldn't
/// save is given up on after the person has said so. Without a question it takes at most
/// `limit`.
fn save_first(
    events: &Receiver<Event>,
    host: &impl Host,
    limit: Duration,
    hide_after: Duration,
) -> bool {
    let mut hidden = false;
    let mut given_up = BTreeSet::new();
    loop {
        let windows = host.windows().difference(&given_up).cloned().collect();
        match ask_all(windows, events, host, limit, hide_after, &mut hidden) {
            Pass::Stay => return false,
            Pass::Done { failed, .. } if !failed.is_empty() && given_up.is_empty() => {
                host.show(failed.first().map_or("", String::as_str));
                if !host.leave_anyway() {
                    return false;
                }
                host.hide();
                hidden = true;
                given_up = failed;
            }
            Pass::Done { asked: true, failed } => given_up.extend(failed),
            Pass::Done { .. } => return true,
        }
    }
}

/// Asks every window to save, and waits for them.
fn ask_all(
    windows: BTreeSet<String>,
    events: &Receiver<Event>,
    host: &impl Host,
    limit: Duration,
    hide_after: Duration,
    hidden: &mut bool,
) -> Pass {
    let mut open: BTreeMap<String, Option<Reply>> =
        windows.into_iter().map(|window| (window, None)).collect();
    for window in open.keys() {
        host.ask(window);
    }
    let mut started = Instant::now();
    let mut failed = BTreeSet::new();
    let mut asked = false;
    while !open.is_empty() {
        let asking = open.values().any(|reply| *reply == Some(Reply::Asking));
        let answered = open.values().all(Option::is_some);
        if !*hidden && !asking && (answered || started.elapsed() >= hide_after) {
            host.hide();
            *hidden = true;
        }
        let event = if asking {
            events.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            let next = if *hidden { limit } else { hide_after };
            events.recv_timeout(next.saturating_sub(started.elapsed()))
        };
        match event {
            Ok(Event::Reply(window, reply)) => {
                let Some(before) = open.get(&window).copied() else { continue };
                if reply == Reply::Stay {
                    if *hidden {
                        host.show(&window);
                    }
                    return Pass::Stay;
                }
                if reply == Reply::Asking {
                    host.show(&window); // Also if the page was slow and the windows are gone.
                    *hidden = false;
                    asked = true;
                    open.insert(window, Some(reply));
                    continue;
                }
                if before == Some(Reply::Asking) {
                    started = Instant::now(); // The save starts after the question.
                }
                match reply {
                    Reply::Saved => drop(open.remove(&window)),
                    Reply::Failed => {
                        // Let the others finish before asking.
                        open.remove(&window);
                        failed.insert(window);
                    }
                    _ => drop(open.insert(window, Some(reply))),
                }
                if before == Some(Reply::Asking) {
                    // Another window may have its question behind this one.
                    let next = open.iter().find(|(_, reply)| **reply == Some(Reply::Asking));
                    if let Some((next, _)) = next {
                        host.show(next);
                    }
                }
            }
            Ok(Event::Gone(window)) => {
                open.remove(&window);
            }
            // A page can hang with its question open. Ask it again, against the clock.
            Ok(Event::Again) if asking => {
                started = Instant::now();
                for (window, reply) in open.iter_mut() {
                    if *reply == Some(Reply::Asking) {
                        *reply = None;
                        host.ask(window);
                    }
                }
            }
            Ok(Event::Again) => {}
            Err(RecvTimeoutError::Timeout) if started.elapsed() < limit => {}
            Err(_) => {
                failed.extend(std::mem::take(&mut open).into_keys());
            }
        }
    }
    if failed.is_empty() && !*hidden && !asked {
        host.hide();
        *hidden = true;
    }
    Pass::Done { failed, asked }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Intent {
    Quit,
    Restart,
    /// The Windows installer quits the app itself, so it has to wait for the save.
    Install,
    /// Closes one window; the app stays.
    Close,
    /// Loads the page of a library's window again.
    Reload,
}

/// The choice in the person's language, sent by the page. English until then.
#[derive(Clone, Debug, Deserialize)]
pub struct Texts {
    title: String,
    body: String,
    keep: String,
    quit: String,
    restart: String,
    close: String,
}

impl Default for Texts {
    fn default() -> Self {
        Self {
            title: "Your latest changes aren’t saved yet".into(),
            body: "OpenBook couldn’t save them in time. If you leave now, they may be lost.".into(),
            keep: "Keep open".into(),
            quit: "Quit anyway".into(),
            restart: "Restart anyway".into(),
            close: "Close anyway".into(),
        }
    }
}

struct Round {
    id: u32,
    /// The one window that closes, or `None` when the whole app leaves.
    window: Option<String>,
    events: Sender<Event>,
    /// It brought its window back and waits for the person.
    question: bool,
}

#[derive(Default)]
struct Rounds {
    last: u32,
    /// At most one for the app and one for each closing window. They don't wait for each
    /// other, so quitting works while a window is still closing.
    open: Vec<Round>,
}

#[derive(Default)]
pub struct Quit {
    /// Windows whose page has said it can save. One that is still loading has nothing to save.
    ready: Mutex<BTreeSet<String>>,
    texts: Mutex<Texts>,
    rounds: Mutex<Rounds>,
    /// The person opened the app again while it was on its way out.
    reopen: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Quit {
    /// Begins a round, or tells the same one already running that someone asked again.
    fn begin(&self, window: Option<&str>) -> Option<(u32, Receiver<Event>)> {
        let mut rounds = lock(&self.rounds);
        if let Some(same) = rounds.open.iter().find(|round| round.window.as_deref() == window) {
            let _ = same.events.send(Event::Again);
            return None;
        }
        let (events, receive) = channel();
        rounds.last += 1;
        let id = rounds.last;
        let window = window.map(Into::into);
        rounds.open.push(Round { id, window, events, question: false });
        Some((id, receive))
    }

    fn end(&self, id: u32) {
        lock(&self.rounds).open.retain(|round| round.id != id);
        if !self.leaving() {
            self.reopen.store(false, Ordering::SeqCst);
        }
    }

    fn reply(&self, id: u32, window: &str, reply: Reply) {
        if let Some(round) = lock(&self.rounds).open.iter().find(|round| round.id == id) {
            let _ = round.events.send(Event::Reply(window.into(), reply));
        }
    }

    fn set_question(&self, id: u32, question: bool) {
        if let Some(round) = lock(&self.rounds).open.iter_mut().find(|round| round.id == id) {
            round.question = question;
        }
    }

    #[cfg(target_os = "macos")]
    pub fn has_question(&self) -> bool {
        lock(&self.rounds).open.iter().any(|round| round.question)
    }

    pub fn leaving(&self) -> bool {
        lock(&self.rounds).open.iter().any(|round| round.window.is_none() && !round.question)
    }

    /// The app was opened again. `true` if it is leaving: it then starts once more afterwards,
    /// and this copy must not show itself.
    pub fn opened_again(&self) -> bool {
        let leaving = self.leaving();
        self.reopen.store(leaving, Ordering::SeqCst);
        leaving
    }

    pub fn starts_again(&self) -> bool {
        self.reopen.load(Ordering::SeqCst)
    }

    /// The page in this window can save.
    pub fn ready(&self, window: &str) {
        lock(&self.ready).insert(window.into());
    }

    /// The window closed, or its page is being replaced.
    pub fn forget(&self, window: &str) {
        if lock(&self.ready).remove(window) {
            for round in &lock(&self.rounds).open {
                let _ = round.events.send(Event::Gone(window.into()));
            }
        }
    }
}

#[derive(Clone, Serialize)]
struct Ask {
    round: u32,
}

struct Desktop {
    app: AppHandle,
    round: u32,
    intent: Intent,
    /// The one window that closes, or `None` when the whole app leaves.
    window: Option<WebviewWindow>,
    /// What this round hid, to bring back exactly that.
    hid: Mutex<Vec<WebviewWindow>>,
    /// The window that the question is about.
    about: Mutex<String>,
}

impl Host for Desktop {
    fn windows(&self) -> BTreeSet<String> {
        let ready = lock(&self.app.state::<Quit>().ready).clone();
        ready
            .into_iter()
            .filter(|ready| self.window.as_ref().map_or(true, |window| window.label() == ready))
            .filter(|ready| self.app.get_webview_window(ready).is_some())
            .collect()
    }

    fn ask(&self, window: &str) {
        #[cfg(target_os = "macos")]
        if window.starts_with(crate::library_window::LABEL) {
            let (app, round, label) = (self.app.clone(), self.round, window.to_string());
            return crate::library_window::save(&self.app, window, round, move |reply| app.state::<Quit>().reply(round, &label, reply));
        }
        let _ = self.app.emit_to(window, "save-before-quit", Ask { round: self.round });
    }

    fn hide(&self) {
        self.app.state::<Quit>().set_question(self.round, false);
        if matches!(self.intent, Intent::Install | Intent::Reload) {
            return; // The person is watching the update in the window, or stays in it.
        }
        if let Some(window) = &self.window {
            let _ = window.hide();
            return;
        }
        #[cfg(target_os = "macos")]
        let _ = self.app.hide(); // Also leaves the Dock and the menu bar.
        #[cfg(not(target_os = "macos"))]
        for window in self.app.webview_windows().into_values() {
            if window.is_visible().unwrap_or(false) && window.hide().is_ok() {
                lock(&self.hid).push(window);
            }
        }
    }

    fn show(&self, window: &str) {
        self.app.state::<Quit>().set_question(self.round, true);
        *lock(&self.about) = window.into();
        if self.window.is_none() {
            #[cfg(target_os = "macos")]
            {
                // Nobody can answer while the Mac waits for us, so stop logging out first.
                crate::terminate::answer(&self.app, false);
                let _ = self.app.show();
            }
            for window in lock(&self.hid).drain(..) {
                let _ = window.show();
            }
        }
        if let Some(window) = self.app.get_webview_window(window) {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }

    fn leave_anyway(&self) -> bool {
        let texts = lock(&self.app.state::<Quit>().texts).clone();
        #[allow(unused_mut)]
        let (mut title, mut body, mut keep) = (texts.title, texts.body, texts.keep);
        #[allow(unused_mut)]
        let mut leave = match self.intent {
            Intent::Quit => texts.quit,
            Intent::Restart | Intent::Install => texts.restart,
            Intent::Close | Intent::Reload => texts.close,
        };
        #[cfg(target_os = "macos")]
        if let Some(words) = crate::library_window::question(&self.app, &lock(&self.about), self.intent) {
            (title, body, keep, leave) = words;
        }
        // Native, because the page may be the part that doesn't work. The first button is
        // the default one, and closing the dialog also keeps the app open.
        let dialog = rfd::AsyncMessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(title)
            .set_description(body)
            .set_buttons(rfd::MessageButtons::OkCancelCustom(keep, leave.clone()));
        // A library's window that closes has its question on it. The others stay free.
        #[cfg(target_os = "macos")]
        let dialog = match self.window.as_ref().filter(|window| window.label().starts_with(crate::library_window::LABEL)) {
            Some(window) => dialog.set_parent(window),
            None => dialog,
        };
        let (send, receive) = channel();
        // Native dialogs have to be created on the main thread.
        let shown = self.app.run_on_main_thread(move || {
            let choice = dialog.show();
            std::thread::spawn(move || {
                let _ = send.send(tauri::async_runtime::block_on(choice));
            });
        });
        // Without a dialog there is no choice to make, and staying would trap the person.
        shown.is_err()
            || !matches!(receive.recv(), Ok(choice) if choice != rfd::MessageDialogResult::Custom(leave))
    }
}

/// Every way out comes through here. Returns at once. `window` is the one that closes, or
/// `None` when the whole app leaves. `done` runs off the main thread with the outcome.
pub fn request(
    app: &AppHandle,
    intent: Intent,
    window: Option<WebviewWindow>,
    done: impl FnOnce(&AppHandle, bool) + Send + 'static,
) {
    let quit = app.state::<Quit>();
    let label = window.as_ref().map(|window| window.label().to_string());
    let Some((round, events)) = quit.begin(label.as_deref()) else {
        return;
    };
    let host = Desktop { app: app.clone(), round, intent, window, hid: Mutex::default(), about: Mutex::default() };
    std::thread::spawn(move || {
        let leave = save_first(&events, &host, SAVE_LIMIT, HIDE_AFTER);
        // Only now: a page can't take it back. One that loads again says it by itself.
        #[cfg(target_os = "macos")]
        if leave && matches!(intent, Intent::Close | Intent::Quit | Intent::Restart) {
            let libraries = host.windows().into_iter().filter(|window| window.starts_with(crate::library_window::LABEL)).collect();
            crate::library_window::say_gone(&host.app, libraries, GOODBYE_LIMIT);
        }
        // Once the app is on its way out, the round stays: asking again changes nothing.
        if !leave || matches!(intent, Intent::Install | Intent::Close | Intent::Reload) {
            host.app.state::<Quit>().end(round);
        }
        done(&host.app, leave);
    });
}

/// Closes a second window once its page has saved. The app itself stays.
pub fn close(window: WebviewWindow) {
    let app = window.app_handle().clone();
    request(&app, Intent::Close, Some(window.clone()), move |_, leave| {
        if leave {
            let _ = window.destroy();
        }
    });
}

/// The page is ready to save, and says how to put the choice to this person.
#[tauri::command]
pub fn quit_ready(window: WebviewWindow, quit: State<Quit>, texts: Texts) {
    *lock(&quit.texts) = texts;
    quit.ready(window.label());
}

#[tauri::command]
pub fn quit_reply(window: WebviewWindow, quit: State<Quit>, round: u32, state: Reply) {
    quit.reply(round, window.label(), state);
}

/// Before an installer that ends the app itself. `false`: the person keeps it open.
#[tauri::command]
pub async fn save_before_install(app: AppHandle) -> bool {
    let (send, receive) = channel();
    request(&app, Intent::Install, None, move |_, leave| {
        let _ = send.send(leave);
    });
    // Without an answer the app is already quitting, and an installer has to wait.
    tauri::async_runtime::spawn_blocking(move || receive.recv().unwrap_or(false))
        .await
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMIT: Duration = Duration::from_millis(400);
    const HIDE: Duration = Duration::from_millis(20);

    /// Records what the round does; `on_ask` plays the page.
    struct Fake<F: Fn(&str, &Sender<Event>)> {
        windows: Vec<String>,
        log: Mutex<Vec<String>>,
        events: Sender<Event>,
        on_ask: F,
        leaves_anyway: bool,
    }

    impl<F: Fn(&str, &Sender<Event>)> Fake<F> {
        fn note(&self, what: &str) {
            lock(&self.log).push(what.into());
        }
    }

    impl<F: Fn(&str, &Sender<Event>)> Host for Fake<F> {
        fn windows(&self) -> BTreeSet<String> {
            self.windows.iter().cloned().collect()
        }
        fn ask(&self, window: &str) {
            self.note(&format!("ask {window}"));
            (self.on_ask)(window, &self.events);
        }
        fn hide(&self) {
            self.note("hide");
        }
        fn show(&self, window: &str) {
            self.note(&format!("show {window}"));
        }
        fn leave_anyway(&self) -> bool {
            self.note("choose");
            self.leaves_anyway
        }
    }

    fn round(
        windows: &[&str],
        leaves_anyway: bool,
        on_ask: impl Fn(&str, &Sender<Event>),
    ) -> (bool, Vec<String>) {
        let (events, receive) = channel();
        let windows = windows.iter().map(|w| w.to_string()).collect();
        let host = Fake { windows, log: Mutex::default(), events, on_ask, leaves_anyway };
        let leave = save_first(&receive, &host, LIMIT, HIDE);
        let log = lock(&host.log).clone();
        (leave, log)
    }

    fn say(events: &Sender<Event>, window: &str, replies: &[Reply]) {
        for reply in replies {
            events.send(Event::Reply(window.into(), *reply)).unwrap();
        }
    }

    fn later(events: &Sender<Event>, ms: u64, event: Event) {
        let events = events.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(ms));
            let _ = events.send(event);
        });
    }

    #[test]
    fn leaves_only_after_every_window_has_saved() {
        let (leave, log) = round(&["main", "win-1"], false, |window, events| {
            say(events, window, &[Reply::Saving]);
            let wait = if window == "main" { 5 } else { 40 };
            later(events, wait, Event::Reply(window.into(), Reply::Saved));
        });
        assert!(leave);
        assert_eq!(log, ["ask main", "ask win-1", "hide"]);
    }

    #[test]
    fn leaves_at_once_when_no_window_has_anything_to_save() {
        assert_eq!(round(&[], false, |_, _| {}), (true, vec!["hide".into()]));
    }

    #[test]
    fn a_page_that_hangs_or_crashed_brings_the_choice_in_time() {
        for quits in [false, true] {
            let started = Instant::now();
            let (leave, log) = round(&["main"], quits, |_, _| {});
            assert_eq!(leave, quits);
            assert!(started.elapsed() >= LIMIT);
            assert_eq!(log[..4], ["ask main", "hide", "show main", "choose"]);
        }
    }

    #[test]
    fn one_failing_window_lets_the_others_finish_and_asks_once() {
        let (leave, log) = round(&["main", "win-1", "win-2"], false, |window, events| {
            say(events, window, &[Reply::Saving]);
            match window {
                "main" => say(events, window, &[Reply::Failed]),
                "win-1" => later(events, 40, Event::Reply(window.into(), Reply::Saved)),
                _ => say(events, window, &[Reply::Failed]),
            }
        });
        assert!(!leave);
        assert_eq!(log, ["ask main", "ask win-1", "ask win-2", "hide", "show main", "choose"]);
    }

    #[test]
    fn a_question_stays_on_screen_for_as_long_as_it_takes() {
        let asked = std::cell::Cell::new(false);
        let (leave, log) = round(&["main"], false, |window, events| {
            if asked.replace(true) {
                return say(events, window, &[Reply::Saved]);
            }
            say(events, window, &[Reply::Asking]);
            let events = events.clone();
            std::thread::spawn(move || {
                std::thread::sleep(LIMIT * 2);
                say(&events, "main", &[Reply::Saving, Reply::Saved]);
            });
        });
        assert!(leave);
        assert_eq!(log, ["ask main", "show main", "hide", "ask main"]);

        let (leave, log) = round(&["main"], true, |window, events| {
            say(events, window, &[Reply::Asking, Reply::Stay]);
        });
        assert!(!leave);
        assert_eq!(log, ["ask main", "show main"]);
    }

    #[test]
    fn work_done_elsewhere_during_a_question_is_saved_too() {
        let asked = std::cell::Cell::new(0);
        let (leave, log) = round(&["main", "win-1"], false, |window, events| {
            asked.set(asked.get() + 1);
            match (window, asked.get()) {
                ("main", _) => say(events, window, &[Reply::Saving, Reply::Saved]),
                (_, 2) => {
                    say(events, window, &[Reply::Asking]);
                    later(events, 20, Event::Reply(window.into(), Reply::Saved));
                }
                _ => say(events, window, &[Reply::Saved]),
            }
        });
        assert!(leave);
        assert_eq!(log[..3], ["ask main", "ask win-1", "show win-1"]);
        assert_eq!(log[3..], ["ask main", "ask win-1", "hide"]);
    }

    #[test]
    fn quitting_anyway_saves_the_rest_once_more_and_never_asks_twice() {
        let asked = std::cell::Cell::new(0);
        let (leave, log) = round(&["main", "win-1"], true, |window, events| {
            asked.set(asked.get() + 1);
            // By the second time, nothing can be saved any more.
            let saves = window == "main" && asked.get() < 3;
            say(events, window, &[if saves { Reply::Saved } else { Reply::Failed }]);
        });
        assert!(leave);
        assert_eq!(log, ["ask main", "ask win-1", "show win-1", "choose", "hide", "ask main"]);
    }

    #[test]
    fn two_questions_come_to_the_front_one_after_the_other() {
        let asked = std::cell::Cell::new(0);
        let (leave, log) = round(&["main", "win-1"], false, |window, events| {
            asked.set(asked.get() + 1);
            match (window, asked.get()) {
                ("main", 1) => say(events, window, &[Reply::Asking]),
                (_, 2) => {
                    say(events, window, &[Reply::Asking, Reply::Saved]);
                    later(events, 20, Event::Reply("main".into(), Reply::Saved));
                }
                _ => say(events, window, &[Reply::Saved]),
            }
        });
        assert!(leave);
        assert_eq!(log[2..5], ["show main", "show win-1", "show main"]);
    }

    #[test]
    fn asking_again_changes_nothing_while_saving_but_gets_past_a_hung_question() {
        let (leave, log) = round(&["main"], false, |window, events| {
            say(events, window, &[Reply::Saving]);
            events.send(Event::Again).unwrap();
            say(events, window, &[Reply::Saved]);
        });
        assert!(leave);
        assert_eq!(log, ["ask main", "hide"]);

        let asked = std::cell::Cell::new(false);
        let (leave, log) = round(&["main"], true, |window, events| {
            if !asked.replace(true) {
                say(events, window, &[Reply::Asking]);
                later(events, 5, Event::Again); // The page has stopped answering by now.
            }
        });
        assert!(leave);
        assert_eq!(log[..3], ["ask main", "show main", "ask main"]);
        assert!(log.contains(&"choose".into()));
    }

    #[test]
    fn a_window_that_closes_or_reloads_is_not_waited_for() {
        let (leave, _) = round(&["main", "win-1"], false, |window, events| {
            match window {
                "main" => say(events, window, &[Reply::Saved]),
                _ => events.send(Event::Gone(window.into())).unwrap(),
            }
        });
        assert!(leave);
    }

    #[test]
    fn a_late_answer_to_an_earlier_round_does_not_count() {
        let quit = Quit::default();
        let (first, _events) = quit.begin(None).unwrap();
        assert!(quit.begin(None).is_none(), "one round at a time");
        assert!(quit.opened_again() && quit.starts_again(), "opened while leaving");
        quit.end(first);
        assert!(!quit.opened_again() && !quit.starts_again());
        let (_, events) = quit.begin(None).unwrap();
        quit.reply(first, "main", Reply::Saved);
        assert!(events.try_recv().is_err());
    }

    #[test]
    fn quitting_works_while_a_second_window_is_still_closing() {
        let quit = Quit::default();
        lock(&quit.ready).insert("win-1".into());
        let (closing, close_events) = quit.begin(Some("win-1")).unwrap();
        assert!(!quit.opened_again(), "closing a window isn't leaving");
        let (leaving, app_events) = quit.begin(None).unwrap();
        quit.reply(closing, "win-1", Reply::Saved);
        assert!(matches!(close_events.try_recv(), Ok(Event::Reply(_, Reply::Saved))));
        assert!(app_events.try_recv().is_err());
        quit.end(closing);
        quit.forget("win-1");
        assert!(matches!(app_events.try_recv(), Ok(Event::Gone(_))), "and isn't waited for");
        quit.set_question(leaving, true);
        assert!(!quit.opened_again(), "a question is on screen, so just show it");
    }
}
