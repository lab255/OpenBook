//! The door's own way into the library of this app. It has the door's key and nothing of the
//! owner's: a request from here can never count as the owner's.

use std::sync::Arc;
use std::time::Duration;

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};

use super::keys::Fingerprint;
use super::mark::{unix_now, CurrentKey, DoorKey, DEVICE_HEADER, DOOR_HEADER};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;
pub type Body = UnsyncBoxBody<Bytes, std::io::Error>;

const CALL_TIME: Duration = Duration::from_secs(5);
const MAX_ANSWER: usize = 64 * 1024;

pub fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed_unsync()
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

    async fn send(&self, key: &Arc<DoorKey>, request: Request<Body>) -> Result<Response<Incoming>, BoxError> {
        let wire = self.connect(key).await?;
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(wire)).await?;
        // Ends by itself once the answer is read or dropped.
        tokio::spawn(connection);
        Ok(sender.send_request(request).await?)
    }

    /// Asks for `target` as `device`. The caller has made sure of the target and the headers.
    pub async fn as_device(&self, key: &Arc<DoorKey>, device: &Fingerprint, mut request: Request<Body>) -> Result<Response<Incoming>, BoxError> {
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
