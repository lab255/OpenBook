//! Opening a library on another computer without going through a server: the door for others,
//! the way to others, and letting a computer in for the first time.
//!
//! Only on this computer so far: both sides use [`HERE`], which nothing can change. All of it
//! is left out unless the app is built with the `direct-door` feature, and released builds
//! are checked for that.

mod door;
mod keys;
mod library;
pub(crate) mod mark;
mod pairing;
mod passing;
mod reach;
#[cfg(all(test, unix))]
mod tests;
mod tls;

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use http_body_util::BodyExt;
use serde::{Serialize, Serializer};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex as AsyncMutex;

use crate::ipc::{self, ConnInfo, StreamMessage};
use door::Door;
use keys::{Connection, Fingerprint, Identity, KeyStore, SystemStore};
use library::Way;
use mark::{unix_now, CurrentKey, DoorKey};
use pairing::{Checked, Desk};
use reach::{Reach, Said, Shown};

/// The one address the door listens on and this app connects to.
pub const HERE: Ipv4Addr = Ipv4Addr::LOCALHOST;

/// Why something isn't possible. The page shows words for it in the person's language.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    Unreachable,
    /// Another computer than the one this app connected to before. Only pairing again helps.
    OtherComputer,
    Version,
    NoKeyStore,
    NotConnected,
    /// The other computer isn't letting anybody in at the moment.
    NotOpen,
    /// Not something that can be asked of another computer.
    NotHere,
    /// This library has no owner, or its owner is signed out.
    NoOwner,
    NotAdded,
}

impl Fault {
    pub const fn text(self) -> &'static str {
        match self {
            Self::Unreachable => "direct-unreachable",
            Self::OtherComputer => "direct-other-computer",
            Self::Version => "direct-version",
            Self::NoKeyStore => "direct-no-key-store",
            Self::NotConnected => "direct-not-connected",
            Self::NotOpen => "direct-not-open",
            Self::NotHere => "direct-not-here",
            Self::NoOwner => "direct-no-owner",
            Self::NotAdded => "direct-not-added",
        }
    }
}

impl Serialize for Fault {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.serialize_str(self.text())
    }
}

/// This computer's name for its person. It is shown to the other side only while pairing.
fn computer_name() -> String {
    #[cfg(unix)]
    let name = {
        let mut buffer = [0u8; 256];
        // SAFETY: the buffer is writable for its whole length, and the last byte stays zero.
        let failed = unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len() - 1) } != 0;
        let end = buffer.iter().position(|byte| *byte == 0).unwrap_or(0);
        if failed { String::new() } else { String::from_utf8_lossy(&buffer[..end]).into_owned() }
    };
    #[cfg(not(unix))]
    let name = std::env::var("COMPUTERNAME").unwrap_or_default();
    passing::plain_name(name.trim_end_matches(".local"))
}

/// Everything this module keeps while the app runs.
pub struct Direct {
    store: Arc<dyn KeyStore>,
    conn: ConnInfo,
    key: CurrentKey,
    parts: AsyncMutex<Option<Parts>>,
    /// The same door, for the moments in which nothing can be waited for.
    door: Mutex<Option<Arc<Door>>>,
    requests: Mutex<HashMap<String, tokio::task::AbortHandle>>,
}

#[derive(Clone)]
struct Parts {
    door: Arc<Door>,
    reach: Arc<Reach>,
}

impl Direct {
    pub fn new(conn: ConnInfo, key: CurrentKey) -> Self {
        Self { store: Arc::new(SystemStore), conn, key, parts: AsyncMutex::default(), door: Mutex::default(), requests: Mutex::default() }
    }

    /// The door and the way out, made at the first use: until then the key store isn't
    /// touched and nothing listens.
    async fn parts(&self, app: &AppHandle) -> Result<Parts, Fault> {
        let mut parts = self.parts.lock().await;
        if let Some(parts) = &*parts {
            return Ok(parts.clone());
        }
        let store = self.store.clone();
        let identity = tauri::async_runtime::spawn_blocking(move || Identity::load_or_make(&*store)).await.map_err(|_| Fault::NoKeyStore)??;
        #[cfg(unix)]
        let way = Way::Socket(self.conn.socket_path.clone().into());
        #[cfg(not(unix))]
        let way = Way::Port(self.conn.local_port);
        let (windows, conn) = (app.clone(), self.conn.clone());
        let desk = Desk::new(move |event| {
            let _ = windows.emit("openbook://direct", event);
        });
        let remove = Box::new(move |device: String| -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
            let conn = conn.clone();
            Box::pin(async move { remove_device(conn, device).await })
        });
        let door = Door::new(identity.clone(), self.store.clone(), way, self.key.clone(), desk, remove)?;
        tokio::spawn(door.clone().run());
        *self.door.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(door.clone());
        let made = Parts { door, reach: Reach::new(identity, self.store.clone()) };
        *parts = Some(made.clone());
        Ok(made)
    }
}

/// The computer was let in, but its person said No, or went away: it goes again, also if the
/// library is just being restarted.
async fn remove_device(conn: ConnInfo, device: String) {
    for _ in 0..30 {
        let (conn, path) = (conn.clone(), format!("/api/devices/{device}"));
        let asked = tauri::async_runtime::spawn_blocking(move || ipc::as_owner(&conn, "DELETE", &path, None, None)).await;
        if matches!(&asked, Ok(Ok((status, answer))) if is_gone(*status, answer)) {
            return;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    eprintln!("[door] a computer that wasn't confirmed is still in the library's list: {device}");
}

/// A library that is just starting doesn't know its door yet, and can't remove anything.
fn is_gone(status: u16, answer: &str) -> bool {
    let no_door = || serde_json::from_str::<Value>(answer).is_ok_and(|said| said["code"] == "no-door");
    (200..300).contains(&status) || (status == 404 && !no_door())
}

/// At the start of the app, if the door was used before.
pub fn resume(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(fault) = app.state::<Direct>().parts(&app).await {
            eprintln!("[door] stays closed: {}", fault.text());
        }
    });
}

/// Before the app stops or restarts the library itself. Waits for a second at most.
pub fn last_look(app: &AppHandle) {
    let Some(direct) = app.try_state::<Direct>() else { return };
    let door = direct.door.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    if let Some(door) = door {
        // On a thread of its own: this can be called from inside the runtime.
        let _ = std::thread::spawn(move || tauri::async_runtime::block_on(door.last_look())).join();
    }
}

type Answer<T> = Result<T, Fault>;

/// "Let another computer connect": for ten minutes one can ask. Says where the door listens.
#[tauri::command]
pub async fn direct_let_in(app: AppHandle, direct: State<'_, Direct>, library: String) -> Answer<u16> {
    let parts = direct.parts(&app).await?;
    crate::remember_direct_door(&app);
    // A library that is just starting says so soon.
    for _ in 0..50 {
        if let Some(key) = parts.door.key() {
            match parts.door.state(&key).await {
                Ok(state) if state.may_pair() => {
                    if !parts.door.desk.is_open() {
                        parts.door.desk.open(&library);
                    }
                    parts.door.look();
                    if let Some(port) = parts.door.port() {
                        return Ok(port);
                    }
                }
                Ok(_) => return Err(Fault::NoOwner),
                Err(_) => {}
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    parts.door.desk.close();
    Err(Fault::Unreachable)
}

#[tauri::command]
pub async fn direct_stop_letting_in(app: AppHandle, direct: State<'_, Direct>) -> Answer<()> {
    let door = direct.parts(&app).await?.door;
    door.desk.close();
    door.look();
    Ok(())
}

/// The person typed the number that the other computer shows. The answer never says more than
/// whether it was right.
#[tauri::command]
pub async fn direct_check_number(app: AppHandle, direct: State<'_, Direct>, typed: String) -> Answer<Checked> {
    direct.parts(&app).await?.door.desk.check(&typed).ok_or(Fault::NotConnected)
}

/// The person chose who uses the other computer. Its key and name come from the connection,
/// not from the page, and the library adds it only with the proof made here.
#[tauri::command]
pub async fn direct_allow(app: AppHandle, direct: State<'_, Direct>, who: Value) -> Answer<()> {
    let door = direct.parts(&app).await?.door;
    let key = door.key().ok_or(Fault::NotAdded)?;
    let (request, device, computer) = door.desk.choose().ok_or(Fault::NotConnected)?;
    let conn = direct.conn.clone();
    let added = tauri::async_runtime::spawn_blocking(move || add_device(&conn, &key, &device, &computer, who)).await;
    let Ok(Some((id, list))) = added else {
        door.desk.not_added(request);
        return Err(Fault::NotAdded);
    };
    let kept = door.keep_list(&list).is_ok();
    if kept && door.desk.added(request, id.clone()) {
        door.look();
        return Ok(());
    }
    tokio::spawn(remove_device(direct.conn.clone(), id));
    Err(Fault::NotConnected)
}

fn add_device(conn: &ConnInfo, key: &DoorKey, device: &Fingerprint, computer: &str, who: Value) -> Option<(String, String)> {
    const PATH: &str = "/api/devices";
    let body = json!({"fingerprint": device, "name": computer, "for": who}).to_string();
    let proof = key.door_mark(unix_now(), "POST", PATH, body.as_bytes());
    let (status, answer) = ipc::as_owner(conn, "POST", PATH, Some(&body), Some(&proof)).ok()?;
    let answer: Value = serde_json::from_str(&answer).ok().filter(|_| (200..300).contains(&status))?;
    Some((answer.get("id")?.as_str()?.into(), answer.get("list")?.as_str()?.into()))
}

#[tauri::command]
pub async fn direct_refuse(app: AppHandle, direct: State<'_, Direct>) -> Answer<()> {
    direct.parts(&app).await?.door.desk.refuse();
    Ok(())
}

/// Something about who may connect changed in the page: look now.
#[tauri::command]
pub async fn direct_look(direct: State<'_, Direct>) -> Answer<()> {
    if let Some(door) = &*direct.door.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        door.look();
    }
    Ok(())
}

/// Asks the computer behind `port` to let this one in. Shows the number to type there.
#[tauri::command]
pub async fn direct_ask(app: AppHandle, direct: State<'_, Direct>, port: u16) -> Answer<Shown> {
    direct.parts(&app).await?.reach.ask(port).await
}

#[tauri::command]
pub async fn direct_ask_said(app: AppHandle, direct: State<'_, Direct>) -> Answer<Said> {
    direct.parts(&app).await?.reach.said().await
}

/// "Does the other computer say connected?" Without a yes nothing is kept on either side.
#[tauri::command]
pub async fn direct_ask_confirm(app: AppHandle, direct: State<'_, Direct>, yes: bool) -> Answer<Connected> {
    direct.parts(&app).await?.reach.confirm(yes).await.map(Connected::from)
}

#[tauri::command]
pub async fn direct_ask_stop(app: AppHandle, direct: State<'_, Direct>) -> Answer<()> {
    direct.parts(&app).await?.reach.stop_asking();
    Ok(())
}

/// A connection as the page knows it: without the other computer's key.
#[derive(Serialize)]
pub struct Connected {
    id: String,
    computer: String,
    library: String,
}

impl From<Connection> for Connected {
    fn from(one: Connection) -> Self {
        Self { id: one.id, computer: one.computer, library: one.library }
    }
}

#[tauri::command]
pub async fn direct_connections(app: AppHandle, direct: State<'_, Direct>) -> Answer<Vec<Connected>> {
    Ok(direct.parts(&app).await?.reach.connections()?.into_iter().map(Connected::from).collect())
}

#[tauri::command]
pub async fn direct_forget(app: AppHandle, direct: State<'_, Direct>, id: String) -> Answer<()> {
    direct.parts(&app).await?.reach.forget(&id)
}

#[tauri::command]
pub async fn direct_found_at(app: AppHandle, direct: State<'_, Direct>, id: String, port: u16) -> Answer<()> {
    direct.parts(&app).await?.reach.found_at(&id, port)
}

/// Asks a connected library for something. The answer comes in pieces, as from this app's own.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn direct_request(
    app: AppHandle,
    direct: State<'_, Direct>,
    stream_id: String,
    library: String,
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    channel: Channel<StreamMessage>,
) -> Answer<()> {
    let reach = direct.parts(&app).await?.reach;
    let task = tokio::spawn(async move {
        let fail = |fault: Fault| {
            let _ = channel.send(StreamMessage::Error { message: fault.text().into() });
        };
        let mut answered = match reach.request(&library, &method, &path, &headers, body.unwrap_or_default()).await {
            Ok(answered) => answered,
            Err(fault) => return fail(fault),
        };
        let headers = answered.response.headers().iter();
        let headers = headers.map(|(name, value)| (name.to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned())).collect();
        if channel.send(StreamMessage::Head { status: answered.response.status().as_u16(), headers }).is_err() {
            return;
        }
        while let Some(frame) = answered.response.body_mut().frame().await {
            let Ok(frame) = frame else { return fail(Fault::Unreachable) };
            if let Ok(data) = frame.into_data() {
                if channel.send(StreamMessage::Chunk { data: base64::engine::general_purpose::STANDARD.encode(data) }).is_err() {
                    return; // the window is gone
                }
            }
        }
        let _ = channel.send(StreamMessage::End);
    });
    direct.requests.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(stream_id.clone(), task.abort_handle());
    let _ = task.await;
    direct.requests.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&stream_id);
    Ok(())
}

#[tauri::command]
pub fn direct_request_abort(direct: State<'_, Direct>, stream_id: String) {
    if let Some(task) = direct.requests.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&stream_id) {
        task.abort();
    }
}

#[cfg(test)]
mod answers {
    use super::is_gone;

    #[test]
    fn a_library_that_is_still_starting_has_removed_nothing() {
        assert!(is_gone(204, "") && is_gone(404, r#"{"error":"device not found"}"#));
        assert!(!is_gone(404, r#"{"error":"x","code":"no-door"}"#) && !is_gone(503, "") && !is_gone(403, ""));
    }
}
