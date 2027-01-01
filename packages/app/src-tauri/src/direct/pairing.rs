//! Letting another computer in for the first time.
//!
//! The computer that asks shows six digits, and the person types them on the computer that
//! allows. Both make them from both keys, a fresh value of each side, each side's role, the
//! version, the names and this one connection. The side that asks commits to its value before
//! it sees the other's, so nobody in between can look for values that give the same digits:
//! a blind guess works once in a million.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{oneshot, watch};

use super::keys::{hex, random, Fingerprint};
use super::passing::plain_name;

/// How long "Let another computer connect" stays open.
pub const OPEN_FOR: Duration = Duration::from_secs(10 * 60);
pub const TRIES: u8 = 3;
/// For one message, when no person is waited for.
pub const MESSAGE_TIME: Duration = Duration::from_secs(10);
/// For the person who asked to say that the other screen says "connected".
pub const CONFIRM_TIME: Duration = Duration::from_secs(2 * 60);
const MAX_MESSAGE: usize = 1024;
/// The clock went on without the app: the computer was asleep.
const SLEPT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "camelCase", deny_unknown_fields)]
pub enum Message {
    /// From the computer that asks: what it will show later can't be changed any more.
    Ask { commitment: String },
    /// From the computer that allows.
    Offer { value: String, library: String, computer: String },
    /// From the computer that asks: what it had committed to.
    Show { value: String, computer: String },
    Allowed,
    Refused { why: Why },
    /// From the computer that asks: its person saw "connected" on the other screen, or not.
    Confirm { yes: bool },
    /// Both sides have kept the connection.
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    WrongNumber,
    TooManyTries,
    NotAllowed,
}

pub async fn send(to: &mut (impl AsyncWrite + Unpin), message: &Message) -> std::io::Result<()> {
    let json = serde_json::to_vec(message)?;
    let length = u16::try_from(json.len()).map_err(|_| std::io::ErrorKind::InvalidData)?;
    to.write_all(&[&length.to_be_bytes()[..], &json].concat()).await?;
    to.flush().await
}

/// The last message: everything is on its way before the connection ends.
pub async fn send_last(to: &mut (impl AsyncWrite + Unpin), message: &Message) -> std::io::Result<()> {
    send(to, message).await?;
    to.shutdown().await
}

pub async fn receive(from: &mut (impl AsyncRead + Unpin)) -> std::io::Result<Message> {
    let length = usize::from(from.read_u16().await?);
    if length > MAX_MESSAGE {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut json = vec![0; length];
    from.read_exact(&mut json).await?;
    Ok(serde_json::from_slice(&json)?)
}

pub async fn receive_soon(from: &mut (impl AsyncRead + Unpin)) -> std::io::Result<Message> {
    tokio::time::timeout(MESSAGE_TIME, receive(from)).await?
}

/// A hash over fields whose ends can't be moved.
fn hash(fields: &[&[u8]]) -> [u8; 32] {
    let mut hash = Sha256::new();
    for field in fields {
        hash.update((field.len() as u64).to_be_bytes());
        hash.update(field);
    }
    hash.finalize().into()
}

/// A side's part of the number, new for every request.
pub fn fresh_value() -> Option<String> {
    random::<32>().map(|value| hex(&value))
}

const VERSION: &[u8] = super::tls::PAIRING;

/// What the computer that asks says first: its key, value and name, hidden.
pub fn commitment(asks: &Fingerprint, value: &str, computer: &str) -> String {
    hex(&hash(&[b"openbook-pairing-commitment", VERSION, b"asks", asks.as_str().as_bytes(), value.as_bytes(), computer.as_bytes()]))
}

pub struct Exchange<'a> {
    pub asks: &'a Fingerprint,
    pub allows: &'a Fingerprint,
    pub asks_value: &'a str,
    pub allows_value: &'a str,
    pub asks_computer: &'a str,
    pub allows_computer: &'a str,
    pub library: &'a str,
    /// Of this one TLS connection, and the same at both ends only if nobody is in between.
    pub connection: &'a [u8; 32],
}

/// The six digits.
pub fn number(exchange: &Exchange) -> String {
    let digest = hash(&[
        b"openbook-pairing-number",
        VERSION,
        b"asks",
        exchange.asks.as_str().as_bytes(),
        exchange.asks_value.as_bytes(),
        exchange.asks_computer.as_bytes(),
        b"allows",
        exchange.allows.as_str().as_bytes(),
        exchange.allows_value.as_bytes(),
        exchange.allows_computer.as_bytes(),
        exchange.library.as_bytes(),
        exchange.connection,
    ]);
    let (first, _) = digest.split_first_chunk::<8>().expect("a hash is longer");
    format!("{:06}", u64::from_be_bytes(*first) % 1_000_000)
}

/// Compares without saying, also by its time, which digit is wrong.
fn same_number(number: &str, typed: &str) -> bool {
    let typed: Vec<u8> = typed.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    typed.len() == number.len() && number.bytes().zip(typed).fold(0, |all, (a, b)| all | (a ^ b)) == 0
}

/// What the person who allows has to be shown next. Never the number.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    /// A computer wants to connect: type the number it shows.
    Asks { computer: String },
    /// It went away, or its person said No.
    Left,
    Connected { computer: String },
    /// Nobody can ask any more.
    Closed,
}

pub enum Answer {
    /// The library knows the computer now.
    Allowed,
    Refused(Why),
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Typing,
    Choosing,
    Saving,
    Answered,
}

struct Request {
    id: u64,
    number: String,
    device: Fingerprint,
    computer: String,
    stage: Stage,
    answer: Option<oneshot::Sender<Answer>>,
}

struct Window {
    id: u64,
    library: String,
    opened: Instant,
    opened_at: SystemTime,
    wrong: u8,
    /// A connection has the one place, whether or not its person is shown yet.
    taken: Option<u64>,
    request: Option<Request>,
    /// Goes with the window, and whoever waits hears of that.
    ends: watch::Sender<()>,
}

impl Window {
    fn over(&self, now: Instant, clock: SystemTime) -> bool {
        let ran = now.saturating_duration_since(self.opened);
        // Time in which the computer slept isn't counted by `Instant` on every system.
        let passed = clock.duration_since(self.opened_at).unwrap_or(ran);
        ran >= OPEN_FOR || passed >= OPEN_FOR || passed > ran + SLEPT
    }
}

/// The one window in which a computer can ask to connect, and the one that asks.
pub struct Desk {
    window: Mutex<Option<Window>>,
    next: std::sync::atomic::AtomicU64,
    tell: Box<dyn Fn(Event) + Send + Sync>,
}

/// The place of one connection at the desk, given back when it ends.
pub struct Place {
    desk: Arc<Desk>,
    id: u64,
    window: watch::Receiver<()>,
    /// Both persons agreed: the window is closed, and the page hasn't heard it yet.
    finishing: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub right: bool,
    /// How often a number can still be typed in this window.
    pub left: u8,
}

impl Desk {
    pub fn new(tell: impl Fn(Event) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { window: Mutex::new(None), next: 1.into(), tell: Box::new(tell) })
    }

    /// Runs `change` on the window if it is still open, and closes it if its time is over.
    fn with<T>(&self, change: impl FnOnce(&mut Window) -> Option<T>) -> Option<T> {
        let mut window = self.window.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if window.as_ref()?.over(Instant::now(), SystemTime::now()) {
            *window = None;
            drop(window);
            (self.tell)(Event::Closed);
            return None;
        }
        window.as_mut().and_then(change)
    }

    fn next_id(&self) -> u64 {
        self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    pub fn open(&self, library: &str) {
        let window = Window { id: self.next_id(), library: plain_name(library), opened: Instant::now(), opened_at: SystemTime::now(), wrong: 0, taken: None, request: None, ends: watch::channel(()).0 };
        *self.window.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(window);
    }

    /// As if the window had been opened this much earlier.
    #[cfg(test)]
    pub fn earlier(&self, by: Duration) {
        self.window.lock().unwrap().as_mut().unwrap().opened_at -= by;
    }

    pub fn is_open(&self) -> bool {
        self.with(|_| Some(())).is_some()
    }

    /// Stop, sleep, quit, and when a computer is connected. Whoever asks is refused.
    pub fn close(&self) {
        let window = self.window.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        if window.is_some() {
            (self.tell)(Event::Closed);
        }
    }

    /// The window in which a computer can ask now, and the library it is for. This takes no
    /// place yet.
    pub fn free(&self) -> Option<(u64, String)> {
        self.with(|window| window.taken.is_none().then(|| (window.id, window.library.clone())))
    }

    /// One computer at a time, and only in the window in which it began to ask.
    pub fn place(self: &Arc<Self>, window: u64) -> Option<Place> {
        let id = self.next_id();
        let window = self.with(|open| {
            (open.id == window && open.taken.is_none()).then(|| {
                open.taken = Some(id);
                open.ends.subscribe()
            })
        })?;
        Some(Place { desk: self.clone(), id, window, finishing: false })
    }

    /// The person typed the number. A wrong one ends this request, and three the window.
    pub fn check(&self, typed: &str) -> Option<Checked> {
        let mut shut = false;
        let checked = self.with(|window| {
            let request = window.request.as_mut().filter(|request| request.stage == Stage::Typing)?;
            if same_number(&request.number, typed) {
                request.stage = Stage::Choosing;
                return Some(Checked { right: true, left: TRIES - window.wrong });
            }
            window.wrong += 1;
            shut = window.wrong >= TRIES;
            if let Some(answer) = window.request.take().and_then(|request| request.answer) {
                let _ = answer.send(Answer::Refused(if shut { Why::TooManyTries } else { Why::WrongNumber }));
            }
            Some(Checked { right: false, left: TRIES - window.wrong })
        });
        if shut {
            self.close();
        }
        checked
    }

    /// The person chose who uses that computer: its key and name, to add it to the library.
    /// `None` unless the right number was typed.
    pub fn choose(&self) -> Option<(u64, Fingerprint, String)> {
        self.with(|window| {
            let request = window.request.as_mut().filter(|request| request.stage == Stage::Choosing)?;
            request.stage = Stage::Saving;
            Some((request.id, request.device.clone(), request.computer.clone()))
        })
    }

    /// The library has added it. `false` if the computer is no longer there, or the window was
    /// closed meanwhile: then it has to be removed again.
    pub fn added(&self, id: u64) -> bool {
        self.with(|window| {
            let request = window.request.as_mut().filter(|request| request.id == id && request.stage == Stage::Saving)?;
            request.stage = Stage::Answered;
            request.answer.take()?.send(Answer::Allowed).ok()
        })
        .is_some()
    }

    /// It isn't certain that the library added it: the person can choose again.
    pub fn not_added(&self, id: u64) {
        self.with(|window| {
            let request = window.request.as_mut().filter(|request| request.id == id && request.stage == Stage::Saving)?;
            request.stage = Stage::Choosing;
            Some(())
        });
    }

    pub fn refuse(&self) {
        self.with(|window| window.request.take()?.answer?.send(Answer::Refused(Why::NotAllowed)).ok());
    }
}

impl Place {
    /// Shows the request to the person. What they decide comes through the receiver, which
    /// ends without an answer when the window closes.
    pub fn show(&self, number: String, device: Fingerprint, computer: String) -> Option<oneshot::Receiver<Answer>> {
        let (answer, decided) = oneshot::channel();
        let request = Request { id: self.id, number, device, computer: computer.clone(), stage: Stage::Typing, answer: Some(answer) };
        self.desk.with(|window| (window.taken == Some(self.id)).then(|| window.request = Some(request)))?;
        (self.desk.tell)(Event::Asks { computer });
        Some(decided)
    }

    /// Waits until this window is closed.
    pub async fn closed(&mut self) {
        while self.window.changed().await.is_ok() {}
    }

    /// The other person agreed as well. That counts only in the window in which this computer
    /// asked, and closes it: one computer per window.
    pub fn finish(&mut self) -> bool {
        let mut window = self.desk.window.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let now = (Instant::now(), SystemTime::now());
        self.finishing = window.as_ref().is_some_and(|window| window.taken == Some(self.id) && !window.over(now.0, now.1));
        if self.finishing {
            *window = None;
        }
        self.finishing
    }

    pub fn connected(self, computer: String) {
        (self.desk.tell)(Event::Connected { computer });
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        if self.finishing {
            return (self.desk.tell)(Event::Closed);
        }
        let left = self.desk.with(|window| {
            if window.taken != Some(self.id) {
                return None;
            }
            window.taken = None;
            window.request.take()
        });
        if left.is_some() {
            (self.desk.tell)(Event::Left);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exchange<'a>(asks: &'a Fingerprint, allows: &'a Fingerprint, connection: &'a [u8; 32]) -> Exchange<'a> {
        Exchange { asks, allows, asks_value: "aa", allows_value: "bb", asks_computer: "Ben's", allows_computer: "Ada's", library: "Recipes", connection }
    }

    #[test]
    fn everything_that_matters_changes_the_number() {
        let (ben, ada, other) = (Fingerprint::of(b"ben"), Fingerprint::of(b"ada"), Fingerprint::of(b"other"));
        let base = exchange(&ben, &ada, &[1; 32]);
        let first = number(&base);
        assert!(first.len() == 6 && first.bytes().all(|b| b.is_ascii_digit()));
        assert_eq!(first, number(&exchange(&ben, &ada, &[1; 32])));
        for changed in [
            exchange(&other, &ada, &[1; 32]),
            exchange(&ben, &other, &[1; 32]),
            exchange(&ada, &ben, &[1; 32]), // the roles
            exchange(&ben, &ada, &[2; 32]), // another connection
            Exchange { asks_value: "ab", ..exchange(&ben, &ada, &[1; 32]) },
            Exchange { allows_value: "ab", ..exchange(&ben, &ada, &[1; 32]) },
            Exchange { library: "Work", ..exchange(&ben, &ada, &[1; 32]) },
            Exchange { asks_computer: "Ada's", allows_computer: "Ben's", ..exchange(&ben, &ada, &[1; 32]) },
        ] {
            assert_ne!(first, number(&changed));
        }
        // A field can't take over the start of the next one.
        assert_ne!(hash(&[b"ab", b"c"]), hash(&[b"a", b"bc"]));
    }

    #[test]
    fn a_commitment_fits_one_key_value_and_name() {
        let (ben, other) = (Fingerprint::of(b"ben"), Fingerprint::of(b"other"));
        let first = commitment(&ben, "aa", "Ben's");
        assert_ne!(first, commitment(&other, "aa", "Ben's"));
        assert_ne!(first, commitment(&ben, "ab", "Ben's"));
        assert_ne!(first, commitment(&ben, "aa", "Mac"));
    }

    fn place(desk: &Arc<Desk>) -> Option<Place> {
        desk.place(desk.free()?.0)
    }

    fn asked(desk: &Arc<Desk>, number: &str) -> (Place, oneshot::Receiver<Answer>) {
        let place = place(desk).unwrap();
        let decided = place.show(number.into(), Fingerprint::of(b"ben"), "Ben's".into()).unwrap();
        (place, decided)
    }

    fn desk() -> (Arc<Desk>, Arc<Mutex<Vec<Event>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let heard = events.clone();
        let desk = Desk::new(move |event| heard.lock().unwrap().push(event));
        (desk, events)
    }

    #[test]
    fn nobody_can_ask_while_the_window_is_closed() {
        let (desk, _) = desk();
        assert!(desk.free().is_none() && desk.check("123456").is_none() && desk.choose().is_none());
        desk.open("Recipes");
        let (first, _) = desk.free().unwrap();
        assert!(desk.place(first).is_some());
        desk.close();
        assert!(desk.place(first).is_none());
        desk.open("Work");
        assert!(desk.place(first).is_none(), "it began to ask in another window");
        assert!(place(&desk).is_some());
    }

    #[test]
    fn one_computer_at_a_time() {
        let (desk, events) = desk();
        desk.open("Recipes");
        let (window, _) = desk.free().unwrap();
        let (first, _decided) = asked(&desk, "123456");
        assert!(desk.free().is_none() && desk.place(window).is_none());
        drop(first);
        assert!(desk.place(window).is_some());
        assert_eq!(*events.lock().unwrap(), [Event::Asks { computer: "Ben's".into() }, Event::Left]);
    }

    #[test]
    fn a_wrong_number_ends_the_request_and_three_end_the_window() {
        let (desk, events) = desk();
        desk.open("Recipes");
        for (typed, left) in [("123457", 2), ("", 1), ("1234567", 0)] {
            let (_place, mut decided) = asked(&desk, "123456");
            assert_eq!(desk.check(typed), Some(Checked { right: false, left }));
            assert!(desk.check("123456").is_none(), "this request is over");
            let why = if left == 0 { Why::TooManyTries } else { Why::WrongNumber };
            assert!(matches!(decided.try_recv(), Ok(Answer::Refused(told)) if told == why));
        }
        assert!(!desk.is_open());
        assert_eq!(events.lock().unwrap().last(), Some(&Event::Closed));
        // Nothing that the page hears has the number in it.
        assert!(!serde_json::to_string(&*events.lock().unwrap()).unwrap().contains("123456"));
    }

    #[test]
    fn a_person_is_chosen_only_after_the_right_number() {
        let (desk, _) = desk();
        desk.open("Recipes");
        let (_place, mut decided) = asked(&desk, "123456");
        assert!(desk.choose().is_none());
        assert_eq!(desk.check(" 123 456 "), Some(Checked { right: true, left: 3 }));
        let (id, device, computer) = desk.choose().unwrap();
        assert!(device == Fingerprint::of(b"ben") && computer == "Ben's");
        assert!(desk.choose().is_none(), "it is being saved");
        desk.not_added(id);
        let (id, ..) = desk.choose().unwrap();
        assert!(!desk.added(id + 1));
        assert!(desk.added(id));
        assert!(matches!(decided.try_recv(), Ok(Answer::Allowed)));
    }

    #[test]
    fn a_computer_that_left_is_not_added() {
        let (desk, _) = desk();
        desk.open("Recipes");
        let (place, decided) = asked(&desk, "123456");
        desk.check("123456");
        let (id, ..) = desk.choose().unwrap();
        drop((place, decided));
        assert!(!desk.added(id));
        let (_place, mut decided) = asked(&desk, "123456");
        desk.check("123456");
        let (id, ..) = desk.choose().unwrap();
        desk.close();
        assert!(!desk.added(id));
        assert!(decided.try_recv().is_err());
    }

    #[test]
    fn the_window_ends_after_ten_minutes_and_when_the_computer_sleeps() {
        let (desk, _) = desk();
        desk.open("Recipes");
        let window = desk.window.lock().unwrap();
        let window = window.as_ref().unwrap();
        let after = |ran: u64, passed: u64| {
            window.over(window.opened + Duration::from_secs(ran), window.opened_at + Duration::from_secs(passed))
        };
        assert!(!after(0, 0) && !after(599, 599) && !after(60, 64));
        assert!(after(600, 600) && after(60, 90) && after(1, 700));
        assert!(!window.over(window.opened + Duration::from_secs(9), window.opened_at - Duration::from_secs(60)), "the clock was put back");
    }

    #[test]
    fn nothing_but_the_known_messages_is_read() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let mut wire = Vec::new();
            send(&mut wire, &Message::Confirm { yes: true }).await.unwrap();
            assert_eq!(receive(&mut &wire[..]).await.unwrap(), Message::Confirm { yes: true });
            for bad in [&b"\xff\xff"[..], b"\x00\x02{}", b"\x00\x05hello", b"\x00\x2b{\"say\":\"confirm\",\"yes\":true,\"more\":\"12345\"}"] {
                assert!(receive(&mut &bad[..]).await.is_err());
            }
        });
    }
}
