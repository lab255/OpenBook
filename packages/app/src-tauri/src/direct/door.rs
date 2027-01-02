//! The door: a listener of its own, next to "This network" and the port for agents.
//!
//! Only computers that were let in get past it, and the library decides about each of them at
//! every connection and again at every request. The door keeps no list. It is open only while
//! the library says that it may be, and only on this computer ([`super::HERE`]).
//!
//! A start of the library and its key belong together. When that library goes, everything that
//! is still running here ends with it, and nothing is kept back or sent again.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use futures_util::future::{select, Either};
use http_body_util::{BodyExt, Limited};
use hyper::body::{Body as HttpBody, Bytes, Frame, Incoming, SizeHint};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::Value;
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;
use tokio::sync::{watch, Notify, Semaphore};
use tokio::task::{AbortHandle, JoinSet};
use tokio_rustls::server::TlsStream;
use tokio_rustls::TlsAcceptor;

use super::keys::{Fingerprint, Identity, KeyStore, Shelf, Unconfirmed, LIST, UNCONFIRMED};
use super::library::{full, Arriving, Body, BoxError, Library, NoAnswer, Standing, State, Way};
use super::mark::{CurrentKey, DoorKey};
use super::pairing::{self, Answer, Desk, Exchange, Message, Why};
use super::{passing, tls, Fault, HERE};

/// What a stranger can use up before the door knows who it is.
const HANDSHAKES: usize = 16;
/// How many can ask to be let in before they have shown that they know how.
const ASKING: usize = 16;
const HANDSHAKE_TIME: Duration = Duration::from_secs(5);
/// What everybody together, and one computer, can have open.
const CONNECTIONS: usize = 128;
const CONNECTIONS_EACH: usize = 32;
const HEAD_TIME: Duration = Duration::from_secs(10);
const HEAD_SIZE: usize = 32 * 1024;
const HEADERS: usize = 64;
/// How long an upload may stand still.
const BODY_IDLE: Duration = Duration::from_secs(30);
/// How often the library is asked whether the door may be open and whether its list changed.
const ASK_EVERY: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_secs(1);
const LAST_ASK: Duration = Duration::from_secs(1);
/// For the key store, and for taking a computer out of the library again.
const KEEP_TIME: Duration = Duration::from_secs(5);

pub struct Door {
    identity: Identity,
    list: Shelf<Option<String>>,
    /// How often another `list` was kept.
    changes: Arc<AtomicU64>,
    unconfirmed: Shelf<Vec<Unconfirmed>>,
    /// The computers that are being let in now.
    coming: Arc<Mutex<Vec<Fingerprint>>>,
    library: Library,
    /// See [`super::Direct::may_open`].
    may_open: watch::Receiver<bool>,
    pub desk: Arc<Desk>,
    acceptor: TlsAcceptor,
    /// Something changed that the door has to look at now.
    look: Notify,
    port: Mutex<Option<u16>>,
    last_port: Mutex<u16>,
    handshakes: Arc<Semaphore>,
    asking: Semaphore,
    connections: Arc<Semaphore>,
    each: Arc<Mutex<HashMap<Fingerprint, usize>>>,
    remove: Remove,
}

/// Takes a computer out of the library again, over the app's own connection. Says whether it
/// is gone.
pub type Remove = Box<dyn Fn(String) -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

/// Runs until it is dropped, and takes everything it started with it.
struct Listening {
    port: u16,
    task: AbortHandle,
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Door {
    pub fn new(identity: Identity, store: Arc<dyn KeyStore>, way: Way, key: CurrentKey, may_open: watch::Receiver<bool>, desk: Arc<Desk>, remove: Remove) -> Result<Arc<Self>, Fault> {
        let acceptor = TlsAcceptor::from(tls::server(&identity).map_err(|_| Fault::NoKeyStore)?);
        Ok(Arc::new(Self {
            identity,
            list: Shelf::new(store.clone(), LIST),
            changes: Arc::default(),
            unconfirmed: Shelf::new(store, UNCONFIRMED),
            coming: Arc::default(),
            library: Library::new(way, key),
            may_open,
            desk,
            acceptor,
            look: Notify::new(),
            port: Mutex::new(None),
            last_port: Mutex::new(0),
            handshakes: Arc::new(Semaphore::new(HANDSHAKES)),
            asking: Semaphore::new(ASKING),
            connections: Arc::new(Semaphore::new(CONNECTIONS)),
            each: Arc::default(),
            remove,
        }))
    }

    /// Where the door listens now.
    pub fn port(&self) -> Option<u16> {
        self.port.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).filter(|_| self.may_open())
    }

    pub fn may_open(&self) -> bool {
        *self.may_open.borrow()
    }

    #[cfg(test)]
    pub fn free_handshakes(&self) -> usize {
        self.handshakes.available_permits()
    }

    /// Something changed: look now, not at the next turn.
    pub fn look(&self) {
        self.look.notify_one();
    }

    pub fn key(&self) -> Option<Arc<DoorKey>> {
        self.library.key()
    }

    /// Keeps the library's latest `list` before anything else is done with an answer. If it
    /// can't be kept, the door stays closed. `seen` is how often it had changed when the
    /// library was asked. `false` if it has changed since: then this answer may be the older one.
    async fn keep_list(&self, state: &State, seen: u64) -> Result<bool, BoxError> {
        let Some(list) = state.list.clone() else { return Ok(true) };
        let changes = self.changes.clone();
        let change = self.list.change(move |kept| {
            if kept.as_ref() == Some(&list) {
                return true;
            }
            if changes.load(Ordering::SeqCst) != seen {
                return false;
            }
            changes.fetch_add(1, Ordering::SeqCst);
            *kept = Some(list);
            true
        });
        Ok(tokio::time::timeout(KEEP_TIME, change).await?.map_err(Fault::text)?)
    }

    pub async fn state(&self, key: &Arc<DoorKey>) -> Result<State, BoxError> {
        for _ in 0..5 {
            let seen = self.changes.load(Ordering::SeqCst);
            let state = self.library.state(key).await?;
            if self.keep_list(&state, seen).await? {
                return Ok(state);
            }
        }
        Err("the list of computers keeps changing".into())
    }

    /// The person chose who uses the computer that asks. `add` adds it to the library and says
    /// whether that answered so.
    pub async fn allow<F: Future<Output = bool>>(self: &Arc<Self>, add: impl FnOnce(Arc<DoorKey>, Fingerprint, String) -> F) -> Result<(), Fault> {
        let key = self.key().ok_or(Fault::NotAdded)?;
        let (request, device, computer) = self.desk.choose().ok_or(Fault::NotConnected)?;
        let _coming = self.coming(&device);
        // First of all it is written down that this one has to go again. An answer that is lost
        // on the way doesn't say whether the library has added it.
        if self.expect(&key, &device).await.is_err() || !add(key.clone(), device, computer).await || self.state(&key).await.is_err() {
            self.desk.not_added(request);
            return Err(Fault::NotAdded);
        }
        if self.desk.added(request) { Ok(()) } else { Err(Fault::NotConnected) }
    }

    async fn expect(&self, key: &Arc<DoorKey>, device: &Fingerprint) -> Result<(), BoxError> {
        let (_, before) = self.library.standing(key, device).await?;
        Ok(tokio::time::timeout(KEEP_TIME, self.write_down(Unconfirmed { fingerprint: device.clone(), before })).await?.map_err(Fault::text)?)
    }

    async fn write_down(&self, one: Unconfirmed) -> Result<(), Fault> {
        let add = |all: &mut Vec<Unconfirmed>| {
            if !all.iter().any(|other| other.fingerprint == one.fingerprint) {
                all.push(one);
            }
        };
        self.unconfirmed.change(add).await
    }

    /// Unless `unless` says otherwise at the very moment of the change.
    async fn forget(&self, device: &Fingerprint, unless: impl FnOnce() -> bool) -> Result<(), BoxError> {
        let change = self.unconfirmed.change(|all| {
            if !unless() {
                all.retain(|one| one.fingerprint != *device);
            }
        });
        Ok(tokio::time::timeout(KEEP_TIME, change).await?.map_err(Fault::text)?)
    }

    async fn all_unconfirmed(&self) -> Result<Vec<Unconfirmed>, BoxError> {
        Ok(tokio::time::timeout(KEEP_TIME, self.unconfirmed.read()).await?.map_err(Fault::text)?)
    }

    fn is_coming(&self, device: &Fingerprint) -> bool {
        self.coming.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(device)
    }

    fn coming(self: &Arc<Self>, device: &Fingerprint) -> Coming {
        self.coming.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(device.clone());
        Coming { door: self.clone(), device: device.clone() }
    }

    /// Takes those out of the library again that were added and never confirmed. What can't be
    /// done now is done at the next turn, or after the next start. Says whether there was one.
    async fn settle(&self, key: &Arc<DoorKey>) -> Result<bool, BoxError> {
        let mut took_out = false;
        for Unconfirmed { fingerprint, before } in self.all_unconfirmed().await? {
            if self.is_coming(&fingerprint) {
                continue;
            }
            let (standing, id) = self.library.standing(key, &fingerprint).await?;
            // It may have begun to ask again in the meantime.
            if self.is_coming(&fingerprint) {
                continue;
            }
            if let Some(id) = id.filter(|_| standing == Standing::Allowed).filter(|id| Some(id) != before.as_ref()) {
                if !tokio::time::timeout(KEEP_TIME, (self.remove)(id)).await? {
                    return Err("the library still has it".into());
                }
                took_out = true;
            }
            self.forget(&fingerprint, || self.is_coming(&fingerprint)).await?;
        }
        Ok(took_out)
    }

    /// Before the app stops or restarts the library itself: nobody is let in any more, and the
    /// door learns of the last changes. Whoever wasn't confirmed is taken out at the next start.
    pub async fn last_look(&self) {
        self.desk.close();
        if let Some(key) = self.key() {
            let _ = tokio::time::timeout(LAST_ASK, self.state(&key)).await;
        }
    }

    /// Follows one start of the library after the other.
    pub async fn run(self: Arc<Self>) {
        let mut keys = self.library.watch();
        loop {
            let key = keys.borrow_and_update().clone();
            if let Some(key) = key {
                // Dropped as soon as that library goes, and everything in it ends.
                let app_goes = match select(Box::pin(self.clone().serve(key)), Box::pin(keys.changed())).await {
                    Either::Left(((), _)) => false,
                    Either::Right((changed, _)) => changed.is_err(),
                };
                *self.port.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
                self.desk.close();
                if app_goes {
                    return;
                }
            } else if keys.changed().await.is_err() {
                return;
            }
        }
    }

    async fn serve(self: Arc<Self>, key: Arc<DoorKey>) {
        let settle = Notify::new();
        select(Box::pin(self.clone().follow(key.clone(), &settle)), Box::pin(self.keep_settling(&key, &settle))).await;
    }

    /// Next to what the library says about the door, which never waits for this.
    async fn keep_settling(&self, key: &Arc<DoorKey>, settle: &Notify) {
        loop {
            settle.notified().await;
            match self.settle(key).await {
                Ok(false) => {}
                Ok(true) => self.look(), // the library's list is another one now
                Err(error) => eprintln!("[door] a computer that wasn't confirmed: {error}"),
            }
        }
    }

    /// Does as the library says.
    async fn follow(self: Arc<Self>, key: Arc<DoorKey>, settle: &Notify) {
        let mut state = loop {
            match self.start(&key).await {
                Ok(()) => match self.state(&key).await {
                    Ok(state) => break state,
                    Err(error) => eprintln!("[door] the library didn't say whether the door may be open: {error}"),
                },
                Err(error) => eprintln!("[door] the library didn't take the door: {error}"),
            }
            tokio::time::sleep(RETRY).await;
        };
        let mut listening: Option<Listening> = None;
        let mut missed = false;
        loop {
            if state.may_pair() && self.may_open() {
                if state.open || self.desk.is_open() {
                    if listening.as_ref().is_none_or(|listening| listening.task.is_finished()) {
                        listening = self.clone().listen(key.clone()).await;
                    }
                } else {
                    listening = None;
                }
            } else {
                self.desk.close();
                listening = None;
            }
            *self.port.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = listening.as_ref().map(|listening| listening.port);
            if missed {
                tokio::time::sleep(RETRY).await;
            } else {
                // Those that are still there can't connect in the meantime: see `admit`.
                settle.notify_one();
                select(Box::pin(self.look.notified()), Box::pin(tokio::time::sleep(ASK_EVERY))).await;
            }
            self.desk.is_open(); // closes it when its time is over or the computer slept
            let asked = self.state(&key).await;
            // One slow answer doesn't cut everybody off. Meanwhile the library still decides
            // about each request, and nobody new gets in without its answer.
            if !missed && asked.as_ref().is_err_and(|error| error.is::<NoAnswer>()) {
                missed = true;
                continue;
            }
            missed = false;
            state = asked.unwrap_or(State { open: false, code: None, list: None });
        }
    }

    async fn start(&self, key: &Arc<DoorKey>) -> Result<(), BoxError> {
        let list = self.list.read().await.map_err(Fault::text)?;
        let seen = self.changes.load(Ordering::SeqCst);
        let answer = self.library.start(key, &self.identity.fingerprint, list.as_deref()).await?;
        self.keep_list(&answer, seen).await.map(|_| ())
    }

    async fn listen(self: Arc<Self>, key: Arc<DoorKey>) -> Option<Listening> {
        let last = *self.last_port.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let listener = match TcpListener::bind((HERE, last)).await {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind((HERE, 0)).await.ok()?,
        };
        let port = listener.local_addr().ok()?.port();
        *self.last_port.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = port;
        let mut may_open = self.may_open.clone();
        let accept = async move {
            let mut running = JoinSet::new();
            loop {
                let Ok((wire, _)) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                while running.try_join_next().is_some() {}
                // Too many at once: this one is let go, without a word.
                let (Ok(handshake), Ok(connection)) = (self.handshakes.clone().try_acquire_owned(), self.connections.clone().try_acquire_owned()) else {
                    continue;
                };
                let (door, key) = (self.clone(), key.clone());
                running.spawn(async move {
                    let shaken = tokio::time::timeout(HANDSHAKE_TIME, door.acceptor.accept(wire)).await;
                    drop(handshake);
                    if let Ok(Ok(stream)) = shaken {
                        door.admit(key, stream).await;
                    }
                    drop(connection);
                });
            }
        };
        // When the owner signs out, everything ends at once, whatever the library does.
        let task = tokio::spawn(async move {
            let accept: Pin<Box<dyn Future<Output = ()> + Send>> = Box::pin(accept);
            select(accept, Box::pin(may_open.wait_for(|may| !may))).await;
        });
        Some(Listening { port, task: task.abort_handle() })
    }

    async fn admit(self: Arc<Self>, key: Arc<DoorKey>, stream: TlsStream<TcpStream>) {
        let connection = stream.get_ref().1;
        let (Some(device), Some(purpose)) = (tls::peer(connection.peer_certificates()), connection.alpn_protocol()) else {
            return;
        };
        if purpose == tls::PAIRING {
            // An end without an answer is all that a computer gets that wasn't asked for.
            let _ = self.pair(&key, device, stream).await;
            self.look();
            return;
        }
        let Some(_one) = self.one_of(&device) else { return };
        let open = match self.state(&key).await {
            Ok(state) if state.may_pair() => state.open,
            _ => return self.look(),
        };
        let allowed = match self.library.standing(&key, &device).await {
            Ok((Standing::Allowed, _)) if open => true,
            Ok((Standing::Removed, _)) => false,
            // A stranger learns nothing.
            _ => return,
        };
        // Nor does one that isn't confirmed yet, or that the door can't tell apart from those.
        // This comes after the library's answer: it is written down before the library adds it.
        if self.all_unconfirmed().await.map_or(true, |all| all.iter().any(|one| one.fingerprint == device)) {
            return;
        }
        let service = hyper::service::service_fn(|request| {
            let (door, key, device) = (&self, &key, &device);
            async move { if allowed { door.pass(key, device, request).await.map_err(std::io::Error::other) } else { Ok(removed()) } }
        });
        // An error ends the connection without an answer. Dropping it breaks off a running one.
        let _ = hyper::server::conn::http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(HEAD_TIME)
            .max_buf_size(HEAD_SIZE)
            .max_headers(HEADERS)
            .serve_connection(TokioIo::new(stream), service)
            .await;
    }

    fn one_of(&self, device: &Fingerprint) -> Option<One> {
        let mut each = self.each.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let count = each.entry(device.clone()).or_default();
        if *count >= CONNECTIONS_EACH {
            return None;
        }
        *count += 1;
        Some(One { each: self.each.clone(), device: device.clone() })
    }

    /// One request of a computer that is allowed. `Err` ends the connection without an answer.
    async fn pass(&self, key: &Arc<DoorKey>, device: &Fingerprint, request: Request<Incoming>) -> Result<Response<Body>, BoxError> {
        let target = request.uri().path_and_query().filter(|_| request.uri().scheme().is_none()).and_then(|asked| passing::target(asked.as_str()));
        let (Some(target), true, Some(headers)) = (target, passing::method(request.method()), passing::to_library(request.headers())) else {
            return Ok(said(StatusCode::FORBIDDEN, "device-not-here"));
        };
        if request.body().size_hint().lower() > passing::MAX_BODY {
            return Ok(said(StatusCode::PAYLOAD_TOO_LARGE, "too-large"));
        }
        let (head, body) = request.into_parts();
        let mut asked = Request::builder().method(head.method).uri(target).body(Body::new(Paced::new(body)))?;
        *asked.headers_mut() = headers;
        let response = self.library.as_device(key, device, asked).await?;
        self.answer(response).await
    }

    /// The library's answer, as far as it is for the other computer.
    async fn answer(&self, response: Response<Arriving>) -> Result<Response<Body>, BoxError> {
        let (head, body) = response.into_parts();
        if head.status.is_redirection() && head.status != StatusCode::NOT_MODIFIED {
            return Ok(said(StatusCode::BAD_GATEWAY, "redirect"));
        }
        let headers = passing::to_app(&head.headers).ok_or("an answer with a header twice")?;
        let body = match head.status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE => {
                let bytes = Limited::new(body, 64 * 1024).collect().await?.to_bytes();
                let said = serde_json::from_slice::<Value>(&bytes).ok().and_then(|json| Some(json.get("code")?.as_str()?.to_string()));
                match said.as_deref() {
                    Some("device-removed" | "device-person-gone" | "device-owner-changed") => {
                        self.look();
                        return Ok(removed());
                    }
                    Some("device-mark" | "device-unknown" | "device-owner-signed-out" | "device-no-owner" | "door-not-started") => {
                        self.look();
                        return Err("the library doesn't answer this computer now".into());
                    }
                    _ => full(bytes),
                }
            }
            // If the library breaks an answer off, so does the door.
            _ => body.map_err(std::io::Error::other).boxed_unsync(),
        };
        let mut passed = Response::new(body);
        *passed.status_mut() = head.status;
        *passed.headers_mut() = headers;
        Ok(passed)
    }

    /// Another computer asks to be let in. See [`super::pairing`].
    async fn pair(self: &Arc<Self>, key: &Arc<DoorKey>, device: Fingerprint, mut stream: TlsStream<TcpStream>) -> Result<(), BoxError> {
        let Some((window, library)) = self.desk.free() else { return Ok(()) };
        // One that says nothing keeps nobody else from asking: it has no place yet.
        let Ok(asking) = self.asking.try_acquire() else { return Ok(()) };
        let Message::Ask { commitment } = pairing::receive_soon(&mut stream).await? else { return Ok(()) };
        let value = pairing::fresh_value().ok_or("no random numbers")?;
        let allows_computer = super::computer_name();
        pairing::send(&mut stream, &Message::Offer { value: value.clone(), library: library.clone(), computer: allows_computer.clone() }).await?;
        let Message::Show { value: asks_value, computer } = pairing::receive_soon(&mut stream).await? else { return Ok(()) };
        if pairing::commitment(&device, &asks_value, &computer) != commitment {
            return Ok(());
        }
        let Some(mut place) = self.desk.place(window) else { return Ok(()) };
        drop(asking);
        // However this ends: if the library has added it and nobody confirmed, it goes again.
        let coming = self.coming(&device);
        let number = pairing::number(&Exchange {
            asks: &device,
            allows: &self.identity.fingerprint,
            asks_value: &asks_value,
            allows_value: &value,
            asks_computer: &computer,
            allows_computer: &allows_computer,
            library: &library,
            connection: &tls::connection_value(stream.get_ref().1)?,
        });
        let shown = crate::names::plain_name(&computer);
        let Some(decided) = place.show(number, device.clone(), shown.clone()) else { return Ok(()) };
        // Nothing is said on the wire while the person decides, so whatever comes is an end.
        let answer = {
            let mut byte = [0];
            match select(decided, Box::pin(tokio::io::AsyncReadExt::read(&mut stream, &mut byte))).await {
                Either::Left((answer, _)) => answer,
                Either::Right(_) => return Ok(()),
            }
        };
        match answer {
            Ok(Answer::Allowed) => {}
            Ok(Answer::Refused(why)) => return Ok(pairing::send_last(&mut stream, &Message::Refused { why }).await?),
            Err(_) => return Ok(pairing::send_last(&mut stream, &Message::Refused { why: Why::NotAllowed }).await?),
        };
        pairing::send(&mut stream, &Message::Allowed).await?;
        let agreed = {
            let answer = Box::pin(tokio::time::timeout(pairing::CONFIRM_TIME, pairing::receive(&mut stream)));
            match select(answer, Box::pin(place.closed())).await {
                Either::Left((answer, _)) => matches!(answer, Ok(Ok(Message::Confirm { yes: true }))),
                Either::Right(_) => false, // Stop, sleep, or its time is over
            }
        };
        if !agreed || !self.key().is_some_and(|now| Arc::ptr_eq(&now, key)) || !place.finish() {
            return Ok(());
        }
        // Before the other side hears it, because it connects right then.
        let one = self.all_unconfirmed().await?.into_iter().find(|one| one.fingerprint == device).ok_or("it wasn't written down")?;
        let mut untold = Untold { one: Some((coming, one)), runtime: Handle::current() };
        self.forget(&device, || false).await?;
        pairing::send_last(&mut stream, &Message::Done).await?;
        untold.one = None;
        place.connected(shown);
        Ok(())
    }
}

/// A computer that is being let in. The door settles what became of it when nobody is at it
/// any more.
struct Coming {
    door: Arc<Door>,
    device: Fingerprint,
}

impl Drop for Coming {
    fn drop(&mut self) {
        let mut coming = self.door.coming.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(at) = coming.iter().position(|one| *one == self.device) {
            coming.remove(at);
        }
        drop(coming);
        self.door.look();
    }
}

/// A computer whose person agreed, but that hasn't heard `Done` yet. If this ends before it
/// has, it is written down again as not confirmed. It can end at any moment: when the owner
/// signs out, the library goes, or the key store takes too long.
struct Untold {
    one: Option<(Coming, Unconfirmed)>,
    runtime: Handle,
}

impl Drop for Untold {
    fn drop(&mut self) {
        if let Some((coming, one)) = self.one.take() {
            self.runtime.spawn(async move {
                // After the change that is still being made, if there is one.
                let _ = coming.door.write_down(one).await;
                drop(coming); // now the door settles it
            });
        }
    }
}

struct One {
    each: Arc<Mutex<HashMap<Fingerprint, usize>>>,
    device: Fingerprint,
}

impl Drop for One {
    fn drop(&mut self) {
        let mut each = self.each.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = each.get_mut(&self.device) {
            *count -= 1;
            if *count == 0 {
                each.remove(&self.device);
            }
        }
    }
}

fn said(status: StatusCode, code: &str) -> Response<Body> {
    let mut response = Response::new(full(format!(r#"{{"error":"{code}","code":"{code}"}}"#)));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert("content-type", hyper::header::HeaderValue::from_static("application/json"));
    headers.insert("cache-control", hyper::header::HeaderValue::from_static("no-store"));
    response
}

/// The last thing a computer hears that was let in once.
fn removed() -> Response<Body> {
    let mut response = said(StatusCode::FORBIDDEN, "device-removed");
    response.headers_mut().insert("connection", hyper::header::HeaderValue::from_static("close"));
    response
}

fn stopped(why: &'static str) -> std::io::Error {
    std::io::Error::other(why)
}

/// An upload that has to end, and to go on.
struct Paced<B> {
    body: B,
    left: u64,
    idle: Pin<Box<tokio::time::Sleep>>,
}

impl<B> Paced<B> {
    fn new(body: B) -> Self {
        Self { body, left: passing::MAX_BODY, idle: Box::pin(tokio::time::sleep(BODY_IDLE)) }
    }
}

impl<B: HttpBody<Data = Bytes, Error: Into<BoxError>> + Unpin> HttpBody for Paced<B> {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        match Pin::new(&mut self.body).poll_frame(context) {
            Poll::Ready(Some(Ok(frame))) => {
                let Ok(data) = frame.into_data() else {
                    return Poll::Ready(Some(Err(stopped("a request with more headers at its end"))));
                };
                let Some(left) = self.left.checked_sub(data.len() as u64) else {
                    return Poll::Ready(Some(Err(stopped("the request is too large"))));
                };
                self.left = left;
                self.idle.as_mut().reset(tokio::time::Instant::now() + BODY_IDLE);
                Poll::Ready(Some(Ok(Frame::data(data))))
            }
            Poll::Ready(other) => Poll::Ready(other.map(|frame| frame.map_err(std::io::Error::other))),
            Poll::Pending => self.idle.as_mut().poll(context).map(|()| Some(Err(stopped("the request stood still")))),
        }
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// Kept out of released builds. CI looks for it in what is released, see
/// `.github/workflows/no-direct-door.sh`.
#[used]
pub static PRESENT: [u8; 41] = *b"openbook-direct-door-is-part-of-this-app\n";

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::{Full, StreamBody};

    #[test]
    fn an_upload_has_an_end_and_goes_on() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        runtime.block_on(async {
            let paced = |left| Paced { left, ..Paced::new(Full::new(Bytes::from_static(b"12345"))) };
            assert_eq!(paced(5).collect().await.unwrap().to_bytes(), "12345");
            assert_eq!(paced(4).collect().await.unwrap_err().to_string(), "the request is too large");
            let silent = StreamBody::new(futures_util::stream::pending::<Result<Frame<Bytes>, std::io::Error>>());
            let paced = Paced { idle: Box::pin(tokio::time::sleep(Duration::from_millis(5))), ..Paced::new(silent) };
            assert_eq!(paced.collect().await.err().unwrap().to_string(), "the request stood still");
        });
    }
}
