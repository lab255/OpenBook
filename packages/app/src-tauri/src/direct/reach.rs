//! Opening a library on another computer that let this one in.
//!
//! The page names a connection and asks for something of that library's API. Everything else
//! happens here: the page never sees a key and can't reach anything but these computers.
//! Nothing is sent before the other side has proven the expected key, and a sign-in or an
//! access key never is.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::{select, Either};
use hyper::body::Incoming;
use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use serde::Serialize;
use tokio::net::TcpStream;
use tokio::sync::{oneshot, OwnedSemaphorePermit, Semaphore};
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

use super::keys::{Connection, Fingerprint, Identity, KeyStore, Shelf, LIBRARIES};
use super::library::{full, Body};
use super::pairing::{self, Exchange, Message, Why};
use super::{passing, tls, Fault, HERE};

/// "Can't reach it" comes after a second, and the open library stays open.
const CONNECT_TIME: Duration = Duration::from_secs(1);
const HANDSHAKE_TIME: Duration = Duration::from_secs(5);
/// To each library, and fewer than its door allows one computer. The rest wait their turn.
const AT_ONCE: usize = 24;
/// How long a library can take until its answer begins. The answer itself can go on for ever,
/// as a live one does.
const ANSWER_TIME: Duration = Duration::from_secs(60);
/// Sending a large request takes longer: at least this many bytes each second.
const SLOWEST: u64 = 128 * 1024;

pub struct Reach {
    identity: Identity,
    libraries: Shelf<Vec<Connection>>,
    /// The places for each library, by the connection's id. One that stands still holds up none
    /// of the others.
    at_once: Mutex<HashMap<String, Arc<Semaphore>>>,
    pub answer_time: Duration,
    asking: Mutex<Option<Asking>>,
}

/// What the person who asks sees: the number to type on the other computer.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub number: String,
    pub computer: String,
    pub library: String,
}

/// What the other computer says. Only the person can tell whether its screen says so too.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Said {
    Connected,
    WrongNumber,
    TooManyTries,
    NotAllowed,
}

struct Asking {
    said: Option<oneshot::Receiver<Result<Said, Fault>>>,
    confirm: Option<oneshot::Sender<bool>>,
    done: Option<oneshot::Receiver<Result<Connection, Fault>>>,
    /// Dropping the request ends it on the other side as well.
    task: tokio::task::AbortHandle,
}

impl Drop for Asking {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A request's place among those running, kept until its answer has been read.
pub struct Answered {
    pub response: Response<Incoming>,
    _place: OwnedSemaphorePermit,
}

impl Reach {
    pub fn new(identity: Identity, store: Arc<dyn KeyStore>) -> Arc<Self> {
        Arc::new(Self { identity, libraries: Shelf::new(store, LIBRARIES), at_once: Mutex::default(), answer_time: ANSWER_TIME, asking: Mutex::default() })
    }

    async fn open(&self, port: u16, expected: Option<Fingerprint>, purpose: &[u8]) -> Result<TlsStream<TcpStream>, Fault> {
        let config = tls::client(&self.identity, expected, purpose).map_err(|_| Fault::NoKeyStore)?;
        let wire = tokio::time::timeout(CONNECT_TIME, TcpStream::connect((HERE, port)))
            .await
            .map_err(|_| Fault::Unreachable)?
            .map_err(|_| Fault::Unreachable)?;
        let name = ServerName::IpAddress(HERE.into());
        let stream = tokio::time::timeout(HANDSHAKE_TIME, TlsConnector::from(config).connect(name, wire))
            .await
            .map_err(|_| Fault::Unreachable)?
            .map_err(|error| tls::fault(&error))?;
        if stream.get_ref().1.alpn_protocol() != Some(purpose) {
            return Err(Fault::Version);
        }
        Ok(stream)
    }

    pub async fn connections(&self) -> Result<Vec<Connection>, Fault> {
        self.libraries.read().await
    }

    /// Forgets a library. Whether its computer still lets this one in is up to that one.
    pub async fn forget(&self, id: &str) -> Result<(), Fault> {
        self.at_once.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(id);
        self.libraries.change(|list| list.retain(|one| one.id != id)).await
    }

    fn places(&self, id: &str) -> Arc<Semaphore> {
        let mut all = self.at_once.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        all.entry(id.to_string()).or_insert_with(|| Arc::new(Semaphore::new(AT_ONCE))).clone()
    }

    /// Asks a connected library for something.
    pub async fn request(&self, id: &str, method: &str, target: &str, headers: &[(String, String)], body: String) -> Result<Answered, Fault> {
        let to = self.connections().await?.into_iter().find(|one| one.id == id).ok_or(Fault::NotConnected)?;
        let method = Method::from_bytes(method.as_bytes()).ok().filter(passing::method).ok_or(Fault::NotHere)?;
        let target = passing::target(target).ok_or(Fault::NotHere)?;
        let mut all = HeaderMap::new();
        for (name, value) in headers {
            all.append(HeaderName::from_bytes(name.as_bytes()).map_err(|_| Fault::NotHere)?, HeaderValue::from_str(value).map_err(|_| Fault::NotHere)?);
        }
        let limit = self.answer_time + Duration::from_secs(body.len() as u64 / SLOWEST);
        let mut request: Request<Body> = Request::new(full(body));
        *request.method_mut() = method;
        *request.uri_mut() = target.parse().map_err(|_| Fault::NotHere)?;
        *request.headers_mut() = passing::to_library(&all).ok_or(Fault::NotHere)?;
        request.headers_mut().insert("host", HeaderValue::from_static("localhost"));
        request.headers_mut().insert("connection", HeaderValue::from_static("close"));

        let place = self.places(id).acquire_owned().await.map_err(|_| Fault::Unreachable)?;
        let stream = self.open(to.port, Some(to.fingerprint), tls::LIBRARY).await?;
        let answer = async {
            let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
            tokio::spawn(connection);
            sender.send_request(request).await
        };
        let answer = tokio::time::timeout(limit, answer).await.map_err(|_| Fault::Unreachable)?;
        let (head, body) = answer.map_err(|_| Fault::Unreachable)?.into_parts();
        if head.status.is_redirection() && head.status != StatusCode::NOT_MODIFIED {
            return Err(Fault::NotHere);
        }
        let mut response = Response::new(body);
        *response.status_mut() = head.status;
        *response.headers_mut() = passing::to_app(&head.headers).ok_or(Fault::NotHere)?;
        Ok(Answered { response, _place: place })
    }

    /// Asks the computer behind `port` to let this one in. An earlier request ends.
    pub async fn ask(self: &Arc<Self>, port: u16) -> Result<Shown, Fault> {
        self.stop_asking();
        let mut stream = self.open(port, None, tls::PAIRING).await?;
        let allows = tls::peer(stream.get_ref().1.peer_certificates()).ok_or(Fault::Unreachable)?;
        let (computer, value) = (super::computer_name(), pairing::fresh_value().ok_or(Fault::NoKeyStore)?);
        let asks = &self.identity.fingerprint;
        let commitment = pairing::commitment(asks, &value, &computer);
        let gone = |_| Fault::NotOpen;
        pairing::send(&mut stream, &Message::Ask { commitment }).await.map_err(gone)?;
        let Message::Offer { value: allows_value, library, computer: allows_computer } = pairing::receive_soon(&mut stream).await.map_err(gone)? else {
            return Err(Fault::NotOpen);
        };
        pairing::send(&mut stream, &Message::Show { value: value.clone(), computer: computer.clone() }).await.map_err(gone)?;
        let number = pairing::number(&Exchange {
            asks,
            allows: &allows,
            asks_value: &value,
            allows_value: &allows_value,
            asks_computer: &computer,
            allows_computer: &allows_computer,
            library: &library,
            connection: &tls::connection_value(stream.get_ref().1).map_err(|_| Fault::Unreachable)?,
        });
        let shown = Shown { number, computer: passing::plain_name(&allows_computer), library: passing::plain_name(&library) };
        let (say, said) = oneshot::channel();
        let (confirm, confirmed) = oneshot::channel();
        let (finish, done) = oneshot::channel();
        let to = Connection { id: String::new(), fingerprint: allows, computer: shown.computer.clone(), library: shown.library.clone(), port };
        let reach = self.clone();
        let task = tokio::spawn(async move {
            let _ = finish.send(reach.wait(stream, to, say, confirmed).await);
        });
        let asking = Asking { said: Some(said), confirm: Some(confirm), done: Some(done), task: task.abort_handle() };
        *self.asking.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(asking);
        Ok(shown)
    }

    async fn wait(&self, mut stream: TlsStream<TcpStream>, mut to: Connection, say: oneshot::Sender<Result<Said, Fault>>, confirmed: oneshot::Receiver<bool>) -> Result<Connection, Fault> {
        let answer = tokio::time::timeout(pairing::OPEN_FOR, pairing::receive(&mut stream)).await;
        let said = match answer {
            Ok(Ok(Message::Allowed)) => Ok(Said::Connected),
            Ok(Ok(Message::Refused { why: Why::WrongNumber })) => Ok(Said::WrongNumber),
            Ok(Ok(Message::Refused { why: Why::TooManyTries })) => Ok(Said::TooManyTries),
            Ok(Ok(Message::Refused { why: Why::NotAllowed })) => Ok(Said::NotAllowed),
            _ => Err(Fault::Unreachable),
        };
        let allowed = said == Ok(Said::Connected);
        let _ = say.send(said);
        if !allowed {
            return Err(Fault::NotConnected);
        }
        // Anybody can say "allowed". Only this computer's person can tell whether it was the
        // one in front of them, so nothing is kept or opened before they said so.
        let mut byte = [0];
        let yes = match select(confirmed, Box::pin(tokio::io::AsyncReadExt::read(&mut stream, &mut byte))).await {
            Either::Left((answer, _)) => answer.unwrap_or(false),
            Either::Right(_) => return Err(Fault::Unreachable),
        };
        if !yes {
            let _ = pairing::send_last(&mut stream, &Message::Confirm { yes: false }).await;
            return Err(Fault::NotConnected);
        }
        pairing::send(&mut stream, &Message::Confirm { yes: true }).await.map_err(|_| Fault::Unreachable)?;
        if pairing::receive_soon(&mut stream).await.ok() != Some(Message::Done) {
            return Err(Fault::Unreachable);
        }
        to.id = uuid::Uuid::new_v4().to_string();
        self.libraries.change(|list| {
            // The same computer again: its entry is replaced, and keeps its place and id.
            match list.iter_mut().find(|one| one.fingerprint == to.fingerprint) {
                Some(one) => {
                    to.id = one.id.clone();
                    *one = to.clone();
                }
                None => list.push(to.clone()),
            }
        }).await?;
        Ok(to)
    }

    fn take<T>(&self, part: impl FnOnce(&mut Asking) -> Option<T>) -> Result<T, Fault> {
        self.asking.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_mut().and_then(part).ok_or(Fault::NotConnected)
    }

    /// Waits for what the other computer says.
    pub async fn said(&self) -> Result<Said, Fault> {
        let said = self.take(|asking| asking.said.take())?;
        said.await.unwrap_or(Err(Fault::NotConnected))
    }

    /// The person says whether the other screen says "connected". Only then is it kept.
    pub async fn confirm(&self, yes: bool) -> Result<Connection, Fault> {
        let (confirm, done) = self.take(|asking| Some((asking.confirm.take()?, asking.done.take()?)))?;
        confirm.send(yes).map_err(|_| Fault::NotConnected)?;
        let done = done.await.unwrap_or(Err(Fault::NotConnected));
        self.stop_asking();
        done
    }

    pub fn stop_asking(&self) {
        self.asking.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
    }

    /// The door listens somewhere else now. Who answers there has to prove the same key.
    pub async fn found_at(&self, id: &str, port: u16) -> Result<(), Fault> {
        self.libraries.change(|list| {
            if let Some(one) = list.iter_mut().find(|one| one.id == id) {
                one.port = port;
            }
        }).await
    }
}
