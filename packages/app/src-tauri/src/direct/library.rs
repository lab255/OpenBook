//! The door's own way into the library of this app. It has the door's key and nothing of the
//! owner's: a request from here can never count as the owner's.

use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Body as HttpBody, Bytes, Frame, Incoming, SizeHint};
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::task::AbortHandle;

use super::keys::Fingerprint;
use super::mark::{unix_now, CurrentKey, DoorKey, DEVICE_HEADER, DOOR_HEADER};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;
pub type Body = UnsyncBoxBody<Bytes, std::io::Error>;

const CALL_TIME: Duration = Duration::from_secs(5);
const MAX_ANSWER: usize = 64 * 1024;

pub fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed_unsync()
}

/// A connection for one request. It ends with this.
struct Running(AbortHandle);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// An answer, with the connection it comes over.
pub struct Arriving {
    body: Incoming,
    _connection: Running,
}

impl HttpBody for Arriving {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, hyper::Error>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// Sends one request over a connection of its own. When this is given up or the answer is
/// dropped, the connection ends, and what wasn't sent by then is never sent.
pub async fn ask(wire: impl AsyncRead + AsyncWrite + Send + Unpin + 'static, request: Request<Body>) -> hyper::Result<Response<Arriving>> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(wire)).await?;
    let connection = Running(tokio::spawn(connection).abort_handle());
    let response = sender.send_request(request).await?;
    Ok(response.map(|body| Arriving { body, _connection: connection }))
}

trait Wire: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Wire for T {}

/// How the library is reached: the same way as by the rest of the app.
#[derive(Clone)]
pub enum Way {
    #[cfg(unix)]
    Socket(std::path::PathBuf),
    #[cfg_attr(unix, allow(dead_code))]
    Port(u16),
}

/// Whether the door may be open.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct State {
    pub open: bool,
    #[serde(default)]
    pub code: Option<String>,
    /// Another value each time the list of devices changes.
    pub list: Option<String>,
}

impl State {
    /// A first computer can be let in, although there is no device yet.
    pub fn may_pair(&self) -> bool {
        self.open || self.code.as_deref() == Some("device-none")
    }
}

#[derive(Debug, PartialEq)]
pub enum Standing {
    Allowed,
    /// It was allowed once. Only such a computer is told so.
    Removed,
    Unknown,
}

/// The library said nothing: it took too long, or the connection failed. Everything else that
/// goes wrong is an answer.
#[derive(Debug)]
pub struct NoAnswer;

impl std::fmt::Display for NoAnswer {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        to.write_str("the library didn't answer")
    }
}

impl std::error::Error for NoAnswer {}

pub struct Library {
    way: Way,
    key: CurrentKey,
}

impl Library {
    pub fn new(way: Way, key: CurrentKey) -> Self {
        Self { way, key }
    }

    pub fn key(&self) -> Option<Arc<DoorKey>> {
        self.key.borrow().clone()
    }

    pub fn watch(&self) -> CurrentKey {
        self.key.clone()
    }

    /// A connection made across a restart may not lead to the library the key is for.
    fn is_current(&self, key: &Arc<DoorKey>) -> bool {
        self.key.borrow().as_ref().is_some_and(|current| Arc::ptr_eq(current, key))
    }

    async fn connect(&self, key: &Arc<DoorKey>) -> Result<Box<dyn Wire>, BoxError> {
        if !self.is_current(key) {
            return Err("the library isn't ready".into());
        }
        let wire: Box<dyn Wire> = match &self.way {
            #[cfg(unix)]
            Way::Socket(path) => Box::new(tokio::net::UnixStream::connect(path).await?),
            Way::Port(port) => Box::new(tokio::net::TcpStream::connect((super::HERE, *port)).await?),
        };
        if !self.is_current(key) {
            return Err("the library was restarted".into());
        }
        Ok(wire)
    }

    async fn send(&self, key: &Arc<DoorKey>, request: Request<Body>) -> Result<Response<Arriving>, BoxError> {
        Ok(ask(self.connect(key).await?, request).await?)
    }

    /// Asks for `target` as `device`. The caller has made sure of the target and the headers.
    pub async fn as_device(&self, key: &Arc<DoorKey>, device: &Fingerprint, mut request: Request<Body>) -> Result<Response<Arriving>, BoxError> {
        let mark = key.device_mark(device, unix_now(), request.method().as_str(), &request.uri().to_string());
        let headers = request.headers_mut();
        headers.insert("host", "localhost".parse()?);
        headers.insert("connection", "close".parse()?);
        headers.insert(DEVICE_HEADER, mark.parse()?);
        self.send(key, request).await
    }

    async fn call(&self, key: &Arc<DoorKey>, method: &str, target: &str, body: Option<Value>) -> Result<Value, BoxError> {
        let body = body.map(|body| body.to_string()).unwrap_or_default();
        let request = Request::builder()
            .method(method)
            .uri(target)
            .header("host", "localhost")
            .header("connection", "close")
            .header("content-type", "application/json")
            .header(DOOR_HEADER, key.door_mark(unix_now(), method, target, body.as_bytes()))
            .body(full(body))?;
        let answer = async {
            let response = self.send(key, request).await.map_err(|_| NoAnswer)?;
            let status = response.status();
            let body = Limited::new(response.into_body(), MAX_ANSWER).collect().await;
            let bytes = body.map_err(|error| if error.is::<hyper::Error>() { NoAnswer.into() } else { error })?.to_bytes();
            if status.is_success() { Ok(serde_json::from_slice(&bytes)?) } else { Err(BoxError::from(format!("the library answered {status}"))) }
        };
        tokio::time::timeout(CALL_TIME, answer).await.map_err(|_| NoAnswer)?
    }

    /// The first call to each start of the library. Until then it refuses everything else.
    pub async fn start(&self, key: &Arc<DoorKey>, door: &Fingerprint, list: Option<&str>) -> Result<State, BoxError> {
        Ok(serde_json::from_value(self.call(key, "POST", "/api/door/start", Some(json!({"door": door, "list": list}))).await?)?)
    }

    pub async fn state(&self, key: &Arc<DoorKey>) -> Result<State, BoxError> {
        Ok(serde_json::from_value(self.call(key, "GET", "/api/door", None).await?)?)
    }

    /// How it stands with a computer, and what the library calls it by.
    pub async fn standing(&self, key: &Arc<DoorKey>, device: &Fingerprint) -> Result<(Standing, Option<String>), BoxError> {
        let answer = self.call(key, "GET", &format!("/api/door/devices/{}", device.as_str()), None).await?;
        let id = answer.get("id").and_then(Value::as_str).map(str::to_string);
        let standing = match answer.get("state").and_then(Value::as_str) {
            Some("allowed") => Standing::Allowed,
            Some("removed" | "ended") => Standing::Removed,
            _ => Standing::Unknown,
        };
        Ok((standing, id))
    }
}
