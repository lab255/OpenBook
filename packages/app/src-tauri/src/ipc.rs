//! Host IPC bridge to the portless local server.
//!
//! The desktop server listens on a Unix domain socket (no TCP port). The webview
//! can't reach a socket directly, so this module bridges it: `api_request`
//! tunnels a single HTTP request over the socket and returns the response, and a
//! background task streams the server's `/api/live` SSE feed and re-emits each
//! frame as a Tauri event the webview's data client subscribes to.
//!
//! HTTP/1.1 is spoken by hand over the stream — no extra crates. Requests use
//! `Connection: close` (one response, read to EOF); the live feed handles the
//! server's chunked transfer encoding via [`ChunkedReader`]. On non-Unix
//! platforms the same code talks to a loopback TCP port (named-pipe support is a
//! follow-up), so Windows still works, just not strictly portless.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine; // brings `.encode`/`.decode` into scope for the chunk codec
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha2::Sha256;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

use crate::sidecar_supervision::{ServerKey, SidecarSupervisor};
use crate::{report_ipc_connect_result, AppState};

/// How the host reaches the local server: a Unix socket path, or a loopback TCP
/// port on platforms without Unix sockets.
#[derive(Clone)]
pub struct ConnInfo {
    pub socket_path: String,
    /// Used only on the non-Unix (loopback TCP) fallback.
    #[cfg_attr(unix, allow(dead_code))]
    pub local_port: u16,
    /// Holds the current server's key, read for every connection: a restart changes it.
    pub supervision: Arc<Mutex<SidecarSupervisor>>,
}

/// Whether requests go over a socket that only the server can answer on, rather than a port.
const PRIVATE_SOCKET: bool = cfg!(unix);

/// The tunnel client's forwarded-request marker (`FORWARDED_HEADER` in the SDK).
const FORWARDED_HEADER: &str = "x-openbook-forwarded";
/// The local-owner secret header (`LOCAL_OWNER_HEADER` in the SDK).
const LOCAL_OWNER_HEADER: &str = "x-openbook-local";
/// Proof that a request came through this bridge (`HOST_BRIDGE_HEADER` in the server's
/// `portKey.ts`). It only lets the request onto the local port, which matters where there
/// is no private socket (Windows). It grants nothing, so relayed requests carry it too, and
/// its value is made for this one purpose ([`host_bridge_proof`]).
const HOST_BRIDGE_HEADER: &str = "x-openbook-host";
/// What the door for other computers puts on its requests (`DEVICE_MARK_HEADER` and
/// `DOOR_CALL_HEADER` in the SDK). It has a connection of its own, so nothing that comes
/// through this bridge carries them, whoever sent it.
const DEVICE_MARK_HEADER: &str = "x-openbook-device";
const DOOR_CALL_HEADER: &str = "x-openbook-door";
/// Shows that a person said yes to another owner in the system's dialog (`OWNER_CHANGE_HEADER`
/// in the SDK). Only `ownership.rs` makes it, so a caller's own copy is dropped.
const OWNER_CHANGE_HEADER: &str = "x-openbook-owner-change";

impl ConnInfo {
    pub fn from_state(state: &AppState) -> Self {
        ConnInfo {
            socket_path: state.socket_path.clone(),
            local_port: state.local_port,
            supervision: state.supervision.clone(),
        }
    }

    fn server_key(&self) -> Option<ServerKey> {
        self.supervision
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .server_key(PRIVATE_SOCKET)
    }
}

/// The value of [`HOST_BRIDGE_HEADER`]. Nothing else can be done with it: the secret can't
/// be worked out from it. The server makes the same one (`hostBridgeProof`).
fn host_bridge_proof(secret: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes any key length");
    mac.update(b"openbook-host-bridge");
    mac.finalize().into_bytes().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// One of the characters HTTP allows in a method or header name.
fn is_token(text: &str) -> bool {
    !text.is_empty()
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Everything before the body of a request to the server. Every request is built here, so
/// this is where a method, path or header that could end its line early is refused.
fn request_head(
    method: &str,
    path: &str,
    connection: &str,
    headers: &[(String, String)],
    body_len: usize,
    secret: &str,
) -> Result<String, String> {
    if !is_token(method) {
        return Err("refused a request with an invalid method".into());
    }
    if !path.starts_with('/') || path.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("refused a request with an invalid path".into());
    }
    if headers.iter().any(|(name, value)| !is_token(name) || value.chars().any(char::is_control)) {
        return Err("refused a request with an invalid header".into());
    }
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: {connection}\r\n");
    push_headers(&mut request, headers, secret);
    request.push_str(&format!("Content-Length: {body_len}\r\n\r\n"));
    Ok(request)
}

/// Append the caller's headers to a hand-built HTTP/1.1 request, applying the
/// bridge's header policy: the host owns the framing headers, the content type
/// defaults to JSON, the caller can never supply the local-owner secret itself,
/// and the secret is stamped only when the request is NOT tunnel-forwarded.
fn push_headers(request: &mut String, headers: &[(String, String)], local_secret: &str) {
    let forwarded = headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case(FORWARDED_HEADER));
    let mut has_content_type = false;
    for (name, value) in headers {
        match name.to_ascii_lowercase().as_str() {
            "host" | "connection" | "content-length" | "transfer-encoding" => continue,
            // Never forward a caller-supplied copy of the secret header: the value
            // below is the only source of truth (a forwarded request that smuggled
            // one in is dropped here; the server also ignores it on the forwarded
            // path — defence in depth).
            LOCAL_OWNER_HEADER | HOST_BRIDGE_HEADER => continue,
            DEVICE_MARK_HEADER | DOOR_CALL_HEADER | OWNER_CHANGE_HEADER => continue,
            "content-type" => has_content_type = true,
            _ => {}
        }
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if !has_content_type {
        request.push_str("Content-Type: application/json\r\n");
    }
    if !local_secret.is_empty() {
        request.push_str(&format!("X-OpenBook-Host: {}\r\n", host_bridge_proof(local_secret)));
        if !forwarded {
            request.push_str(&format!("X-OpenBook-Local: {local_secret}\r\n"));
        }
    }
}

/// The reconstructed HTTP response handed back to the webview's `fetch` shim.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponse {
    pub status: u16,
    /// Response headers (hop-by-hop framing stripped), so the forwarding tunnel
    /// can re-emit `content-type` etc. instead of an untyped body.
    pub headers: Vec<(String, String)>,
    pub body: String,
}

/// A frame of the live feed, mirroring an SSE `event:`/`data:` pair.
#[derive(Clone, Serialize)]
struct LiveFrame {
    event: String,
    data: String,
}

trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}

/// Shuts the underlying socket down (`Shutdown::Both`) from another thread,
/// unblocking a `read` that is parked on an infinite stream — see
/// [`api_request_stream`]'s cancellation. Called at most once.
type ShutdownFn = Box<dyn FnOnce() + Send>;

/// Open the socket and return it alongside a [`ShutdownFn`] over a *clone* of it.
/// The clone shares the same underlying socket, so shutting it down from the
/// abort task unblocks the streaming read on the original (no busy-poll).
#[cfg(unix)]
fn connect_with_shutdown(conn: &ConnInfo) -> std::io::Result<(Box<dyn Stream>, ShutdownFn)> {
    use std::net::Shutdown;
    use std::os::unix::net::UnixStream;
    let stream = UnixStream::connect(&conn.socket_path)?;
    stream.set_read_timeout(Some(Duration::from_secs(180)))?;
    let dup = stream.try_clone()?;
    let shutdown: ShutdownFn = Box::new(move || {
        let _ = dup.shutdown(Shutdown::Both);
    });
    Ok((Box::new(stream), shutdown))
}

#[cfg(not(unix))]
fn connect_with_shutdown(conn: &ConnInfo) -> std::io::Result<(Box<dyn Stream>, ShutdownFn)> {
    use std::net::{Shutdown, TcpStream};
    let stream = TcpStream::connect(("127.0.0.1", conn.local_port))?;
    stream.set_read_timeout(Some(Duration::from_secs(180)))?;
    let dup = stream.try_clone()?;
    let shutdown: ShutdownFn = Box::new(move || {
        let _ = dup.shutdown(Shutdown::Both);
    });
    Ok((Box::new(stream), shutdown))
}

/// Connect only while there is a key, and hand both back only if the key is still the same
/// afterwards: a connection made across a restart may not lead to the server it is for.
fn with_current_key<K: PartialEq, T>(
    key: impl Fn() -> Option<K>,
    connect: impl FnOnce() -> std::io::Result<T>,
) -> std::io::Result<(K, T)> {
    let not_ready = || std::io::Error::new(std::io::ErrorKind::NotConnected, "the server isn't ready");
    let before = key().ok_or_else(not_ready)?;
    let connection = connect()?;
    if key().as_ref() == Some(&before) {
        Ok((before, connection))
    } else {
        Err(not_ready())
    }
}

type Dialled = (ServerKey, (Box<dyn Stream>, ShutdownFn));

/// The one way to reach the server: a connection, and the key of the server it leads to.
fn dial(conn: &ConnInfo) -> std::io::Result<Dialled> {
    with_current_key(|| conn.server_key(), || connect_with_shutdown(conn))
}

pub(crate) fn probe(conn: &ConnInfo) -> bool {
    dial(conn).is_ok()
}

/// [`dial`], retrying briefly to ride out server startup / a publish respawn.
fn dial_retry(conn: &ConnInfo, attempts: u32) -> std::io::Result<Dialled> {
    let mut last: Option<std::io::Error> = None;
    for _ in 0..attempts {
        match dial(conn) {
            Ok(v) => return Ok(v),
            Err(e) => {
                last = Some(e);
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::new(std::io::ErrorKind::NotConnected, "no server socket")))
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Decode a chunked-transfer body (`<hex>\r\n<data>\r\n…0\r\n\r\n`) into bytes.
fn dechunk(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(nl) = find(data, b"\r\n") {
        let size = std::str::from_utf8(&data[..nl])
            .ok()
            .and_then(|s| usize::from_str_radix(s.trim().split(';').next().unwrap_or("").trim(), 16).ok());
        let Some(size) = size else { break };
        data = &data[nl + 2..];
        if size == 0 || data.len() < size {
            break;
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size..];
        if data.len() >= 2 {
            data = &data[2..]; // trailing CRLF
        }
    }
    out
}

/// Parse a buffered HTTP/1.1 response into (status, headers, body).
fn parse_response(raw: &[u8]) -> Result<ApiResponse, String> {
    let sep = find(raw, b"\r\n\r\n").ok_or("malformed response (no header terminator)")?;
    let head = String::from_utf8_lossy(&raw[..sep]);
    let body_bytes = &raw[sep + 4..];

    let mut lines = head.lines();
    let status = lines
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or("malformed response (no status)")?;

    // Keep the response headers, but drop the hop-by-hop framing: the body is
    // de-chunked below and re-served by the webview's `Response`, which sets its
    // own length, so a stale content-length/transfer-encoding would corrupt it.
    let mut headers = Vec::new();
    let mut chunked = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let (name, value) = (name.trim(), value.trim());
        match name.to_ascii_lowercase().as_str() {
            "transfer-encoding" => chunked = value.eq_ignore_ascii_case("chunked"),
            "content-length" | "connection" => {}
            _ => headers.push((name.to_string(), value.to_string())),
        }
    }

    let body = if chunked { dechunk(body_bytes) } else { body_bytes.to_vec() };
    Ok(ApiResponse {
        status,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

/// How long the body of an answer is, where that is known before it ends. Otherwise the body says
/// so itself, as one in chunks does, or it ends with the connection.
fn body_length(method: &str, status: u16, chunked: bool, content_length: Option<usize>) -> Option<usize> {
    // These never have one, whatever their headers say.
    if method.eq_ignore_ascii_case("HEAD") || matches!(status, 204 | 304) {
        return Some(0);
    }
    content_length.filter(|_| !chunked)
}

/// Where the body of an answer ends.
enum End {
    After(usize),
    LastChunk,
    Connection,
}

/// The same for the head of an answer as it came.
fn body_end(method: &str, head: &[u8]) -> End {
    let head = String::from_utf8_lossy(head);
    let mut lines = head.lines();
    let Some(status) = lines.next().and_then(|line| line.split_whitespace().nth(1)?.parse().ok()) else { return End::Connection };
    let (mut chunked, mut length) = (false, None);
    for (name, value) in lines.filter_map(|line| line.split_once(':')) {
        match name.trim().to_ascii_lowercase().as_str() {
            "transfer-encoding" => chunked = true,
            "content-length" => length = value.trim().parse().ok(),
            _ => {}
        }
    }
    match body_length(method, status, chunked, length) {
        Some(length) => End::After(length),
        None if chunked => End::LastChunk,
        None => End::Connection,
    }
}

/// Whether the last chunk is there, with everything that can follow it. `next` is where the
/// first chunk begins that wasn't there in full the last time.
fn has_last_chunk(raw: &[u8], next: &mut usize) -> bool {
    let line = |from: usize| find(&raw[from..], b"\r\n").map(|length| from + length);
    while let Some(end) = line(*next) {
        let size = String::from_utf8_lossy(&raw[*next..end]);
        // Without a size nobody can tell where the next one begins.
        let Ok(size) = usize::from_str_radix(size.split(';').next().unwrap_or("").trim(), 16) else { return false };
        if size == 0 {
            let mut from = end + 2;
            while let Some(end) = line(from) {
                if end == from {
                    return true;
                }
                from = end + 2;
            }
            return false;
        }
        let after = end.saturating_add(size).saturating_add(4);
        if after > raw.len() {
            return false;
        }
        *next = after;
    }
    false
}

/// `false` if the connection is closed.
fn read_more(stream: &mut impl Read, raw: &mut Vec<u8>) -> std::io::Result<bool> {
    let mut buf = [0u8; 16 * 1024];
    loop {
        match stream.read(&mut buf) {
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                return Ok(n > 0);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

/// Reads one answer. It is complete where it says that it ends: the server can keep the
/// connection open after it, even when asked to close it.
fn read_answer(stream: &mut impl Read, method: &str) -> std::io::Result<Vec<u8>> {
    let mut raw = Vec::new();
    let body_at = loop {
        let looked = raw.len().saturating_sub(3); // the end of the head can come in two parts
        if !read_more(stream, &mut raw)? {
            return Ok(raw);
        }
        if let Some(end) = find(&raw[looked..], b"\r\n\r\n") {
            break looked + end + 4;
        }
    };
    match body_end(method, &raw[..body_at]) {
        End::After(length) => {
            let end = body_at.saturating_add(length);
            stream.take(end.saturating_sub(raw.len()) as u64).read_to_end(&mut raw)?;
            raw.truncate(end);
        }
        End::LastChunk => {
            let mut next = body_at;
            while !has_last_chunk(&raw, &mut next) && read_more(stream, &mut raw)? {}
        }
        End::Connection => _ = stream.read_to_end(&mut raw)?,
    }
    Ok(raw)
}

fn blocking_request(
    conn: &ConnInfo,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: Option<&str>,
) -> Result<ApiResponse, String> {
    let dialled = dial_retry(conn, 60).map_err(|e| format!("ipc connect failed: {e}"))?;
    send_request(dialled, method, path, headers, body)
}

/// Whether the library behind `conn` has an owner, asked of the server itself.
/// `None` when it can't be told: one connection attempt, no waiting for a server
/// that is still starting.
pub(crate) fn library_has_owner(conn: &ConnInfo) -> Option<bool> {
    let response = send_request(dial(conn).ok()?, "GET", "/api/instance", &[], None).ok()?;
    parse_has_owner(response.status, &response.body)
}

fn parse_has_owner(status: u16, body: &str) -> Option<bool> {
    if status != 200 {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(body)
        .ok()?
        .get("claimed")?
        .as_bool()
}

/// A request with a person's sign-in and nothing else: it doesn't say that it comes from the
/// library's own computer. `owner_change` makes the proof that the person said yes, from the
/// secret of the very server that the request goes to.
pub(crate) fn signed_in(
    conn: &ConnInfo,
    method: &str,
    path: &str,
    body: Option<&str>,
    identity: &str,
    owner_change: Option<&dyn Fn(&str) -> String>,
) -> Result<(u16, String), String> {
    let (key, (mut stream, _)) = dial_retry(conn, 60).map_err(|e| format!("ipc connect failed: {e}"))?;
    let proof = owner_change.map(|make| make(&key.secret));
    let request = signed_in_request(method, path, body.unwrap_or(""), identity, proof.as_deref(), &key.secret)?;
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let raw = read_answer(&mut stream, method).map_err(|e| e.to_string())?;
    parse_response(&raw).map(|response| (response.status, response.body))
}

fn signed_in_request(method: &str, path: &str, body: &str, identity: &str, owner_change: Option<&str>, secret: &str) -> Result<String, String> {
    let headers = [("X-OpenBook-Identity", identity), ("X-OpenBook-Client", "1")].map(|(name, value)| (name.to_string(), value.to_string()));
    // Without the secret it has no proof in it. Those that belong there come after the headers
    // of a caller were dealt with.
    let mut request = request_head(method, path, "close", &headers, body.len(), "")?;
    request.truncate(request.len() - 2);
    if !secret.is_empty() {
        request.push_str(&format!("X-OpenBook-Host: {}\r\n", host_bridge_proof(secret)));
    }
    if let Some(proof) = owner_change {
        request.push_str(&format!("X-OpenBook-Owner-Change: {proof}\r\n"));
    }
    Ok(request + "\r\n" + body)
}

/// A request of the app itself to add or remove a computer that may connect. `door_proof` shows
/// that the computer's key came from the door and not from the page, which can't get here.
#[cfg(feature = "direct-door")]
pub(crate) fn as_owner(conn: &ConnInfo, method: &str, path: &str, body: Option<&str>, door_proof: Option<&str>) -> Result<(u16, String), String> {
    let (key, (mut stream, _)) = dial_retry(conn, 20).map_err(|e| format!("ipc connect failed: {e}"))?;
    let request = owner_request(method, path, body.unwrap_or(""), door_proof, &key.secret)?;
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let raw = read_answer(&mut stream, method).map_err(|e| e.to_string())?;
    parse_response(&raw).map(|response| (response.status, response.body))
}

#[cfg(feature = "direct-door")]
fn owner_request(method: &str, path: &str, body: &str, door_proof: Option<&str>, secret: &str) -> Result<String, String> {
    let mut request = request_head(method, path, "close", &[], body.len(), secret)?;
    if let Some(proof) = door_proof {
        // After the headers of a caller were dealt with: none of them can be this one.
        request.truncate(request.len() - 2);
        request.push_str(&format!("X-OpenBook-Door: {proof}\r\n\r\n"));
    }
    Ok(request + body)
}

fn send_request(
    (key, (mut stream, _)): Dialled,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: Option<&str>,
) -> Result<ApiResponse, String> {
    let body = body.unwrap_or("");
    let request = request_head(method, path, "close", headers, body.len(), &key.secret)? + body;
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    stream.flush().ok();
    let raw = read_answer(&mut stream, method).map_err(|e| e.to_string())?;
    parse_response(&raw)
}

/// Tunnel one HTTP request to the local server over the host socket. The webview
/// passes the verbatim API path (e.g. `/api/pages`); the blocking socket IO runs
/// off the async runtime.
#[tauri::command]
pub async fn api_request(
    app: AppHandle,
    state: State<'_, AppState>,
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
) -> Result<ApiResponse, String> {
    let conn = ConnInfo::from_state(&state);
    let generation = state
        .supervision
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .generation();
    let result = tauri::async_runtime::spawn_blocking(move || blocking_request(&conn, &method, &path, &headers, body.as_deref()))
        .await
        .map_err(|e| e.to_string())?;
    let connected = match &result {
        Ok(_) => true,
        Err(error) => !error.starts_with("ipc connect failed:"),
    };
    report_ipc_connect_result(&app, generation, connected);
    result
}

// ── Streaming request bridge (the forwarding tunnel) ─────────────────────────
//
// `api_request` above buffers the whole response (`read_answer`) before
// returning — fine for finite `/api` calls, fatal for `/api/live`, which never
// closes. The forwarding tunnel serves arbitrary inbound requests (including a
// browser's `EventSource` to `/api/live`) over this same socket; buffering an
// infinite SSE body forwards NOTHING and the relay aborts at 120s (OB-284). So
// the tunnel uses `api_request_stream` instead: it sends the status+headers as
// soon as they're known, then each body chunk as it arrives, over a per-call
// `Channel` — the streaming sibling of the `/api/live` bridge below.
//
// Delivery rides a Tauri `ipc::Channel<StreamMessage>` rather than an app-global
// `emit`: the channel is scoped to the one invocation (no cross-window id
// collision) and ordered by construction (`Head` → `Chunk`s → terminal), so the
// webview never has to reassemble or de-dupe. Channels are Rust→JS only, so
// cancellation still flows back through `api_request_abort` keyed by the same
// caller-minted (globally unique) `stream_id`.

/// One message in a streamed response, sent over the request's `Channel`. `head`
/// lands first (so the tunnel can answer HTTP 200 promptly), then `chunk`s as the
/// body arrives, then exactly one terminal `end`/`error`.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StreamMessage {
    Head { status: u16, headers: Vec<(String, String)> },
    /// A body slice, **base64-encoded** so any response type streams verbatim
    /// (the webview decodes it back to a `Uint8Array`). Serde would otherwise
    /// emit a `Vec<u8>` as a JSON integer array — ~4–6× expansion over the bridge,
    /// which the tunnel now pays on EVERY forwarded request (incl. large
    /// export/asset downloads); base64 is ~1.33× and stays byte-exact.
    Chunk { data: String },
    End,
    Error { message: String },
}

/// An in-flight streaming request, keyed by the caller-minted (UUID) request id.
/// The `shutdown` handle (a clone of the socket) lets [`api_request_abort`]
/// unblock the parked read; `cancelled` covers the brief window before `connect`
/// returns a socket to shut down (an abort that races the dial is remembered, not
/// lost). The id is a UUID minted in the webview, so it's unique across windows.
struct StreamSlot {
    cancelled: bool,
    shutdown: Option<ShutdownFn>,
}

fn streams() -> &'static Mutex<HashMap<String, StreamSlot>> {
    static STREAMS: OnceLock<Mutex<HashMap<String, StreamSlot>>> = OnceLock::new();
    STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Stream one HTTP request to the local server, sending the response back over
/// `channel` instead of buffering it. Used by the forwarding tunnel's `localFetch`
/// so SSE (and any response) flows live rather than blocking until its end.
/// Register synchronously so Stop cannot overtake a queued socket worker.
#[tauri::command]
pub fn api_request_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    stream_id: String,
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    channel: Channel<StreamMessage>,
) -> Result<(), String> {
    let conn = ConnInfo::from_state(&state);
    let generation = state
        .supervision
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .generation();
    streams().lock().unwrap().insert(stream_id.clone(), StreamSlot { cancelled: false, shutdown: None });
    tauri::async_runtime::spawn_blocking(move || {
        let result = stream_request(
            &app,
            generation,
            &channel,
            &conn,
            &stream_id,
            &method,
            &path,
            &headers,
            body.as_deref(),
        );
        // A terminal frame so the webview can close (or error) its ReadableStream;
        // harmless if the consumer already cancelled after an abort.
        match result {
            Ok(()) => {
                let _ = channel.send(StreamMessage::End);
            }
            Err(e) => {
                let _ = channel.send(StreamMessage::Error { message: e.to_string() });
            }
        }
        streams().lock().unwrap().remove(&stream_id);
    });
    Ok(())
}

/// Abort an in-flight [`api_request_stream`] (the tunnel request was cancelled —
/// the viewer closed the page / the relay dropped the exchange). The `Channel` is
/// Rust→JS only, so this is the JS→Rust half: shut the socket down so the parked
/// read returns at once, and remember the cancel if the dial hasn't produced a
/// socket yet.
#[tauri::command]
pub fn api_request_abort(stream_id: String) {
    let mut map = streams().lock().unwrap();
    if let Some(slot) = map.get_mut(&stream_id) {
        slot.cancelled = true;
        if let Some(shutdown) = slot.shutdown.take() {
            drop(map); // don't hold the lock across the socket shutdown
            shutdown();
        }
    }
}

fn stream_request(
    app: &AppHandle,
    generation: u64,
    channel: &Channel<StreamMessage>,
    conn: &ConnInfo,
    stream_id: &str,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: Option<&str>,
) -> std::io::Result<()> {
    let (key, (stream, shutdown)) = match dial_retry(conn, 60) {
        Ok(v) => v,
        Err(e) => {
            streams().lock().unwrap().remove(stream_id);
            report_ipc_connect_result(app, generation, false);
            return Err(std::io::Error::new(std::io::ErrorKind::NotConnected, format!("ipc connect failed: {e}")));
        }
    };
    report_ipc_connect_result(app, generation, true);
    // Install the shutdown handle — unless an abort already arrived during the
    // dial, in which case tear down immediately rather than stream into the void.
    {
        let mut map = streams().lock().unwrap();
        match map.get_mut(stream_id) {
            Some(slot) if slot.cancelled => {
                drop(map);
                shutdown();
                return Ok(());
            }
            Some(slot) => slot.shutdown = Some(shutdown),
            None => return Ok(()), // removed already; nothing to do
        }
    }

    let mut reader = BufReader::new(stream);
    // Keep-alive (not `close`): the server streams an infinite body (SSE) rather
    // than being asked to end after one response.
    let body = body.unwrap_or("");
    let request = request_head(method, path, "keep-alive", headers, body.len(), &key.secret)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?
        + body;
    reader.get_mut().write_all(request.as_bytes())?;
    reader.get_mut().flush().ok();
    pass_on(reader, method, channel)
}

/// Sends the answer that `reader` gives to the page as it arrives, up to its end.
fn pass_on(mut reader: impl BufRead + 'static, method: &str, channel: &Channel<StreamMessage>) -> std::io::Result<()> {
    // Parse the status line + headers, noting the body framing.
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Ok(()); // closed before any response
    }
    let status: u16 = line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "malformed status line"))?;

    let mut headers_out: Vec<(String, String)> = Vec::new();
    let mut chunked = false;
    let mut content_length: Option<usize> = None;
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
        let Some((name, value)) = line.split_once(':') else { continue };
        let (name, value) = (name.trim(), value.trim());
        match name.to_ascii_lowercase().as_str() {
            // Strip hop-by-hop framing — the webview's `Response` re-frames the body.
            "transfer-encoding" => chunked = value.eq_ignore_ascii_case("chunked"),
            "content-length" => content_length = value.parse().ok(),
            "connection" => {}
            _ => headers_out.push((name.to_string(), value.to_string())),
        }
    }

    // Send the head as soon as it's known so the tunnel answers HTTP 200 promptly
    // (the browser's EventSource sees `open` instead of waiting out the abort).
    // A `send` error means the channel's webview-side consumer is already gone
    // (e.g. a reload that never fired `api_request_abort`): self-reap rather than
    // stream into the void. Returning `Ok(())` drops the socket here and lets the
    // caller remove the registry entry, so the `spawn_blocking` thread is freed.
    if channel.send(StreamMessage::Head { status, headers: headers_out }).is_err() {
        return Ok(());
    }

    // Stream the body. De-chunk on the fly (SSE is chunked); a fixed-length body
    // reads exactly `content-length`, and one that can't have a body reads nothing;
    // anything else reads to EOF.
    let mut remaining = body_length(method, status, chunked, content_length);
    let mut body_reader: Box<dyn Read> = if chunked {
        Box::new(ChunkedReader::new(reader))
    } else {
        Box::new(reader)
    };
    let mut buf = [0u8; 16 * 1024];
    loop {
        if remaining == Some(0) {
            break;
        }
        let want = remaining.map_or(buf.len(), |left| left.min(buf.len()));
        let n = match body_reader.read(&mut buf[..want]) {
            Ok(0) => break, // EOF, the 0-chunk, or an abort shutdown
            Ok(n) => n,
            // The 180s read timeout is a liveness backstop, not stream-end: an SSE
            // stream that's idle between frames (or a slow `EISCONN` retry) surfaces
            // as `WouldBlock`/`TimedOut` — keep waiting, don't tear it down. Only a
            // real socket error / EOF (above) ends the stream; an abort closes the
            // socket, which returns EOF here.
            Err(ref e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        };
        // Base64 keeps the payload compact (vs. serde's JSON integer array) and
        // byte-exact. A `send` error means the consumer was torn down without an
        // `api_request_abort` (webview reload): self-reap on this frame instead of
        // parking the thread until the read times out / the next ping closes us.
        let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
        if channel.send(StreamMessage::Chunk { data: encoded }).is_err() {
            return Ok(());
        }
        if let Some(r) = remaining.as_mut() {
            *r = r.saturating_sub(n);
        }
    }
    Ok(())
}

/// A `Read` that decodes HTTP/1.1 chunked transfer encoding on the fly, so the
/// SSE parser above it sees a clean byte stream.
struct ChunkedReader<R: BufRead> {
    inner: R,
    remaining: usize,
    done: bool,
}

impl<R: BufRead> ChunkedReader<R> {
    fn new(inner: R) -> Self {
        ChunkedReader { inner, remaining: 0, done: false }
    }
}

impl<R: BufRead> Read for ChunkedReader<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.done {
            return Ok(0);
        }
        if self.remaining == 0 {
            let mut line = String::new();
            if self.inner.read_line(&mut line)? == 0 {
                self.done = true;
                return Ok(0);
            }
            let hex = line.trim().split(';').next().unwrap_or("");
            let size = usize::from_str_radix(hex, 16)
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "bad chunk size"))?;
            if size == 0 {
                self.done = true;
                return Ok(0);
            }
            self.remaining = size;
        }
        let want = out.len().min(self.remaining);
        let n = self.inner.read(&mut out[..want])?;
        self.remaining -= n;
        if self.remaining == 0 {
            let mut crlf = [0u8; 2];
            let _ = self.inner.read_exact(&mut crlf); // consume the chunk's trailing CRLF
        }
        Ok(n)
    }
}

/// Stream `/api/live` over the socket once, emitting each SSE frame as a Tauri
/// event. Returns when the connection ends (server restart / publish respawn).
fn run_live_once(app: &AppHandle, conn: &ConnInfo) -> std::io::Result<()> {
    let (key, (stream, _)) = dial_retry(conn, 60)?;
    let mut reader = BufReader::new(stream);
    // The live bridge is the app's own subscription, so it carries the local-owner
    // stamp: without it the feed resolves as an anonymous guest and, on a claimed
    // instance, is silently filtered down to guest-readable pages (or rejected
    // outright under `guestAccess: 'off'`) — the desktop's own sidebar would stop
    // updating for restricted pages.
    let accept = [("Accept".to_string(), "text/event-stream".to_string())];
    let request = request_head("GET", "/api/live", "keep-alive", &accept, 0, &key.secret)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    reader.get_mut().write_all(request.as_bytes())?;
    reader.get_mut().flush().ok();

    // Consume the response headers; note whether the body is chunked (it is).
    let mut chunked = false;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        if line.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            chunked = true;
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
    }

    // Connected: tell the webview so it resyncs (OB-132), then stream frames.
    let _ = app.emit("openbook://live-status", "open");

    let mut body: Box<dyn BufRead> = if chunked {
        Box::new(BufReader::new(ChunkedReader::new(reader)))
    } else {
        Box::new(reader)
    };

    let mut event = String::new();
    let mut data = String::new();
    loop {
        line.clear();
        if body.read_line(&mut line)? == 0 {
            return Ok(()); // stream ended
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            if !data.is_empty() {
                let _ = app.emit(
                    "openbook://live",
                    LiveFrame { event: std::mem::take(&mut event), data: std::mem::take(&mut data) },
                );
            }
            event.clear();
            data.clear();
        } else if let Some(rest) = trimmed.strip_prefix("event:") {
            event = rest.trim().to_string();
        } else if let Some(rest) = trimmed.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
        }
        // id:/retry:/comments are ignored.
    }
}

/// Start the background live bridge: stream the server's SSE feed and re-emit it
/// to all windows, reconnecting (with a disconnect notice) across server restarts.
pub fn start_live_bridge(app: AppHandle, conn: ConnInfo) {
    std::thread::spawn(move || loop {
        let _ = run_live_once(&app, &conn);
        // Dropped (startup race, or a publish respawn) — tell the webview so it
        // re-syncs on the next open, then retry.
        let _ = app.emit("openbook://live-status", "error");
        std::thread::sleep(Duration::from_millis(500));
    });
}

#[cfg(test)]
mod chunk_codec_tests {
    use base64::Engine;

    /// `StreamMessage::Chunk` carries the body as base64 (compact over the bridge);
    /// `tauriStreamFetch`'s `base64ToBytes` decodes it back. Prove the wire form
    /// round-trips EVERY byte value — including non-UTF-8 bytes a raw `Vec<u8>`
    /// would have survived — so the swap stays byte-exact.
    #[test]
    fn base64_chunk_roundtrip_is_byte_exact() {
        let original: Vec<u8> = (0..=255u8).cycle().take(4096).collect();
        let encoded = base64::engine::general_purpose::STANDARD.encode(&original);
        // The encoded payload is pure ASCII, so no raw bytes leak into the JSON
        // string serde emits for the `Channel`.
        assert!(encoded.is_ascii());
        let decoded = base64::engine::general_purpose::STANDARD.decode(&encoded).unwrap();
        assert_eq!(decoded, original);
    }

    /// Pin the exact encoding the webview's `atob` must agree with (standard
    /// alphabet, `=`-padded) so an accidental engine swap is caught.
    #[test]
    fn base64_chunk_matches_known_vector() {
        let enc = base64::engine::general_purpose::STANDARD.encode(b"OpenBook \x00\xff");
        assert_eq!(enc, "T3BlbkJvb2sgAP8=");
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(enc).unwrap(),
            b"OpenBook \x00\xff"
        );
    }

    #[test]
    fn library_owner_is_known_only_from_a_clear_answer() {
        assert_eq!(super::parse_has_owner(200, r#"{"claimed":true}"#), Some(true));
        assert_eq!(super::parse_has_owner(200, r#"{"claimed":false}"#), Some(false));
        assert_eq!(super::parse_has_owner(200, r#"{"guestAccess":"write"}"#), None);
        assert_eq!(super::parse_has_owner(200, r#"{"claimed":"yes"}"#), None);
        assert_eq!(super::parse_has_owner(200, "not json"), None);
        assert_eq!(super::parse_has_owner(503, r#"{"claimed":true}"#), None);
    }
}

#[cfg(test)]
mod request_tests {
    use super::{host_bridge_proof, request_head, with_current_key};
    use std::cell::{Cell, RefCell};

    fn owned(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect()
    }

    fn head(headers: &[(&str, &str)]) -> String {
        request_head("GET", "/api/pages", "close", &owned(headers), 0, "s3cret").unwrap()
    }

    #[test]
    fn the_bridge_proof_is_the_one_the_server_makes() {
        // The same pair is in the server's `portKey.test.ts`.
        assert_eq!(host_bridge_proof("s3cret"), "6519c10ae4b74cdf8bc6215f6e767c4cff6a0159739df12bc227bbd48810c5fb");
    }

    #[test]
    fn the_apps_own_requests_carry_the_owner_secret_and_the_bridge_proof() {
        let sent = head(&[("Accept", "application/json")]);
        assert!(sent.contains("X-OpenBook-Local: s3cret\r\n"));
        assert!(sent.contains(&format!("X-OpenBook-Host: {}\r\n", host_bridge_proof("s3cret"))));
    }

    #[test]
    fn a_relayed_request_carries_the_proof_and_nothing_of_the_secret() {
        let sent = head(&[("x-openbook-forwarded", "1")]);
        assert!(sent.contains("X-OpenBook-Host: "));
        assert!(!sent.to_ascii_lowercase().contains("x-openbook-local"));
        assert!(!sent.contains("s3cret"));
    }

    #[test]
    fn a_callers_own_copies_of_either_header_are_dropped() {
        let sent = head(&[
            ("X-OpenBook-Forwarded", "1"),
            ("X-OpenBook-Host", "guess"),
            ("x-openbook-local", "guess"),
        ]);
        assert!(!sent.contains("guess"));
        assert_eq!(sent.matches("X-OpenBook-Host").count(), 1);
    }

    #[cfg(feature = "direct-door")]
    #[test]
    fn a_computer_is_added_with_both_proofs_and_removed_with_the_owners() {
        let sent = super::owner_request("POST", "/api/devices", "{}", Some("v1.1.ab"), "s3cret").unwrap();
        for header in ["X-OpenBook-Local: s3cret\r\n", "X-OpenBook-Host: ", "X-OpenBook-Door: v1.1.ab\r\n", "Content-Length: 2\r\n"] {
            assert_eq!(sent.matches(header).count(), 1, "{header}");
        }
        assert!(sent.ends_with("\r\n\r\n{}") && sent.matches("\r\n\r\n").count() == 1);
        assert!(!sent.contains("Forwarded"));
        assert!(!super::owner_request("DELETE", "/api/devices/1", "", None, "s3cret").unwrap().contains("X-OpenBook-Door"));
    }

    #[test]
    fn a_sign_in_stands_for_itself() {
        let sent = super::signed_in_request("PUT", "/api/instance", "{}", "a.b.c", Some("v1.1.ab"), "s3cret").unwrap();
        for header in ["X-OpenBook-Identity: a.b.c\r\n", "X-OpenBook-Client: 1\r\n", "X-OpenBook-Host: ", "X-OpenBook-Owner-Change: v1.1.ab\r\n", "Content-Length: 2\r\n"] {
            assert_eq!(sent.matches(header).count(), 1, "{header}");
        }
        assert!(!sent.contains("X-OpenBook-Local") && !sent.contains("s3cret"));
        assert!(sent.ends_with("\r\n\r\n{}") && sent.matches("\r\n\r\n").count() == 1);
        let asks = super::signed_in_request("GET", "/api/instance", "", "a.b.c", None, "s3cret").unwrap();
        assert!(!asks.contains("Owner-Change") && asks.ends_with("\r\n\r\n"));
        assert!(super::signed_in_request("GET", "/api/instance", "", "a\r\nX-OpenBook-Local: x", None, "s3cret").is_err());
    }

    #[test]
    fn a_yes_to_another_owner_never_comes_from_a_caller() {
        for forwarded in [&[][..], &[("X-OpenBook-Forwarded", "1")][..]] {
            let sent = head(&[forwarded, &[("X-OpenBook-Owner-Change", "v1.guess"), ("x-openbook-owner-change", "v1.guess")][..]].concat()).to_ascii_lowercase();
            assert!(!sent.contains("owner-change") && !sent.contains("guess"));
        }
    }

    #[test]
    fn nothing_through_the_bridge_passes_for_another_computer() {
        for forwarded in [&[][..], &[("X-OpenBook-Forwarded", "1")][..]] {
            let marks = [("X-OpenBook-Device", "v1.guess"), ("x-openbook-door", "v1.guess")];
            let sent = head(&[forwarded, &marks[..]].concat()).to_ascii_lowercase();
            assert!(!sent.contains("x-openbook-device"));
            assert!(!sent.contains("x-openbook-door"));
            assert!(!sent.contains("guess"));
        }
    }

    #[test]
    fn a_request_is_one_request() {
        let sent = request_head("POST", "/api/pages?q=a%20b", "close", &owned(&[("If-Match", "\"é\"")]), 7, "s3cret").unwrap();
        assert!(sent.starts_with("POST /api/pages?q=a%20b HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"));
        assert!(sent.ends_with("Content-Length: 7\r\n\r\n"));
        assert_eq!(sent.matches("\r\n\r\n").count(), 1);
    }

    #[test]
    fn what_could_end_a_line_early_is_refused() {
        let build = |method: &str, path: &str, headers: &[(&str, &str)]| {
            request_head(method, path, "close", &owned(headers), 0, "s3cret")
        };
        for path in [
            "/api/pages HTTP/1.1\r\nHost: localhost\r\nContent-Length: 400\r\n\r\n",
            "/api/pages HTTP/1.1",
            "/api/\npages",
            "/api/\rpages",
            "/api/\tpages",
            "/api/\0pages",
            "/api/\u{85}pages",
            "api/pages",
            "",
        ] {
            assert!(build("GET", path, &[]).is_err(), "{path:?}");
        }
        for method in ["", "GET ", "GET /x HTTP/1.1\r\n", "GE\tT", "GET\0"] {
            assert!(build(method, "/api/pages", &[]).is_err(), "{method:?}");
        }
        for header in [
            ("X-A\r\nX-B", "1"),
            ("X-A: 1\r\nX-B", "1"),
            ("x-openbook-forwarded ", "1"),
            ("", "1"),
            ("X-A", "1\r\nX-B: 2"),
            ("X-A", "1\n"),
            ("X-A", "1\0"),
        ] {
            assert!(build("GET", "/api/pages", &[header]).is_err(), "{header:?}");
        }
    }

    #[test]
    fn nothing_is_dialled_without_a_key() {
        let dialled = Cell::new(false);
        let result = with_current_key(
            || None::<u8>,
            || {
                dialled.set(true);
                Ok(())
            },
        );
        assert!(result.is_err() && !dialled.get());
    }

    #[test]
    fn a_connection_made_across_a_restart_is_dropped() {
        let across = |keys: Vec<Option<u8>>| {
            let keys = RefCell::new(keys.into_iter());
            with_current_key(|| keys.borrow_mut().next().unwrap(), || Ok(()))
        };
        assert!(across(vec![Some(1), Some(2)]).is_err());
        assert!(across(vec![Some(1), None]).is_err());
        assert_eq!(across(vec![Some(1), Some(1)]).unwrap().0, 1);
    }
}

/// What the server says, over a real connection. It keeps that open until the app closes it,
/// unless it closes it itself.
#[cfg(test)]
mod answer_tests {
    use super::*;
    use std::net::{Shutdown, TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::thread::{sleep, spawn, JoinHandle};

    /// Longer than an answer needs, and a failure where the app waits for more.
    const PATIENCE: Duration = Duration::from_secs(5);
    const PAUSE: Duration = Duration::from_millis(5);

    #[derive(Clone, Copy, PartialEq)]
    enum Then {
        StaysOpen,
        Closes,
    }

    /// A connection to a server that hears one request and answers it in these parts. What it
    /// heard comes back once the connection is closed.
    fn server(parts: &[&str], then: Then) -> (TcpStream, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let app = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        app.set_read_timeout(Some(PATIENCE)).unwrap();
        let parts: Vec<String> = parts.iter().map(|part| part.to_string()).collect();
        let serves = spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_nodelay(true).unwrap();
            let (mut heard, mut buf) = (Vec::new(), [0u8; 4096]);
            while find(&heard, b"\r\n\r\n").is_none() {
                let n = stream.read(&mut buf).unwrap();
                heard.extend_from_slice(&buf[..n]);
            }
            for part in parts {
                let _ = stream.write_all(part.as_bytes());
                sleep(PAUSE);
            }
            match then {
                Then::Closes => drop(stream.shutdown(Shutdown::Write)),
                Then::StaysOpen => while stream.read(&mut buf).is_ok_and(|n| n > 0) {},
            }
            String::from_utf8(heard).unwrap()
        });
        (app, serves)
    }

    fn ask(method: &str, headers: &[(&str, &str)], parts: &[&str], then: Then) -> (Result<(u16, String), String>, String) {
        let (app, serves) = server(parts, then);
        let headers: Vec<(String, String)> = headers.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        let mut supervision = SidecarSupervisor::new(true);
        supervision.starting(supervision.generation(), "s3cret".into());
        let key = supervision.server_key(true).unwrap();
        let said = send_request((key, (Box::new(app), Box::new(|| ()))), method, "/api/pages/1", &headers, None);
        (said.map(|answer| (answer.status, answer.body)), serves.join().unwrap())
    }

    fn said(method: &str, parts: &[&str], then: Then) -> Result<(u16, String), String> {
        ask(method, &[], parts, then).0
    }

    /// The same through the one that passes an answer on as it comes.
    fn streamed(method: &'static str, parts: &[&str], then: Then) -> (mpsc::Receiver<serde_json::Value>, JoinHandle<std::io::Result<()>>) {
        let (mut app, _) = server(parts, then);
        let (tell, told) = mpsc::channel();
        let channel = Channel::new(move |message| {
            let tauri::ipc::InvokeResponseBody::Json(message) = message else { panic!("not JSON") };
            tell.send(serde_json::from_str(&message).unwrap()).unwrap();
            Ok(())
        });
        let passes = spawn(move || {
            app.write_all(b"GET / HTTP/1.1\r\n\r\n")?;
            pass_on(BufReader::new(app), method, &channel)
        });
        (told, passes)
    }

    fn body(told: impl Iterator<Item = serde_json::Value>) -> String {
        let chunk = |one: serde_json::Value| base64::engine::general_purpose::STANDARD.decode(one["data"].as_str()?).ok();
        String::from_utf8(told.filter_map(chunk).flatten().collect()).unwrap()
    }

    /// Everything that it passed on, once it has ended.
    fn passed_on(method: &'static str, parts: &[&str], then: Then) -> (u64, String) {
        let (told, passes) = streamed(method, parts, then);
        let head = told.recv_timeout(PATIENCE).unwrap();
        let all: Vec<_> = std::iter::from_fn(|| told.recv_timeout(PATIENCE).map_or_else(|error| {
            assert_eq!(error, mpsc::RecvTimeoutError::Disconnected, "it has to end");
            None
        }, Some)).collect();
        passes.join().unwrap().unwrap();
        (head["status"].as_u64().unwrap(), body(all.into_iter()))
    }

    const NOTHING: [(&str, u16, &str); 6] = [
        ("DELETE", 204, "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"),
        ("DELETE", 204, "HTTP/1.1 204 No Content\r\n\r\n"),
        ("GET", 304, "HTTP/1.1 304 Not Modified\r\nContent-Length: 12\r\n\r\n"),
        ("GET", 304, "HTTP/1.1 304 Not Modified\r\n\r\n"),
        ("HEAD", 200, "HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\n"),
        ("HEAD", 200, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"),
    ];

    #[test]
    fn an_answer_without_a_body_is_complete_with_its_head() {
        for (method, status, head) in NOTHING {
            assert_eq!(said(method, &[head], Then::StaysOpen), Ok((status, String::new())), "{head}");
            assert_eq!(passed_on(method, &[head], Then::StaysOpen), (status.into(), String::new()), "{head}");
        }
    }

    #[test]
    fn a_delete_by_somebody_who_is_signed_in_ends_while_the_connection_stays_open() {
        let signed_in = [("X-OpenBook-Identity", "a.b.c"), ("X-OpenBook-Client", "1")];
        let (said, heard) = ask("DELETE", &signed_in, &["HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"], Then::StaysOpen);
        assert_eq!(said, Ok((204, String::new())));
        assert!(heard.starts_with("DELETE /api/pages/1 HTTP/1.1\r\n") && heard.contains("X-OpenBook-Identity: a.b.c\r\n"));
    }

    #[test]
    fn an_answer_with_a_length_ends_there() {
        let long = "x".repeat(40_000);
        let whole = format!("HTTP/1.1 200 OK\r\ncontent-length: 40000\r\n\r\n{long}");
        for parts in [
            vec![whole.as_str()],
            vec![&whole[..10], &whole[10..]],
            // Within the end of the head, right after it, and within the body.
            vec![&whole[..40], &whole[40..42], &whole[42..]],
            vec![&whole[..43], &whole[43..]],
            vec![&whole[..30_000], &whole[30_000..]],
        ] {
            for then in [Then::StaysOpen, Then::Closes] {
                assert_eq!(said("GET", &parts, then), Ok((200, long.clone())));
                assert_eq!(passed_on("GET", &parts, then), (200, long.clone()));
            }
        }
        let more = ["HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello and more"];
        assert_eq!(said("GET", &more, Then::StaysOpen), Ok((200, "hello".into())));
        assert_eq!(passed_on("GET", &more, Then::StaysOpen), (200, "hello".into()));
        let empty = ["HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"];
        assert_eq!(said("GET", &empty, Then::StaysOpen), Ok((200, String::new())));
    }

    #[test]
    fn an_answer_in_chunks_is_read_to_its_last_one() {
        // A length beside the chunks doesn't count.
        for head in ["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n"] {
            let whole = format!("{head}5\r\nhello\r\n7\r\n, world\r\n0\r\n\r\n");
            for parts in [vec![head, "5\r\nhello\r\n", "7\r\n, world\r\n", "0\r\n\r\n"], vec![&whole]] {
                for then in [Then::StaysOpen, Then::Closes] {
                    assert_eq!(said("GET", &parts, then), Ok((200, "hello, world".into())));
                    assert_eq!(passed_on("GET", &parts, then), (200, "hello, world".into()));
                }
            }
        }
    }

    #[test]
    fn the_last_chunk_is_known_wherever_the_parts_begin() {
        // The text looks like a last chunk itself, and lines can follow the real one.
        let whole = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9;a=b\r\n12\r\n0\r\n\r\n\r\n3\r\nabc\r\n0\r\nA: 1\r\nB: 2\r\n\r\n";
        let body = "12\r\n0\r\n\r\nabc";
        let at = whole.find("9;a").unwrap();
        for cut in at..whole.len() {
            let mut next = at;
            assert!(!has_last_chunk(&whole.as_bytes()[..cut], &mut next), "{cut}");
            assert!(has_last_chunk(whole.as_bytes(), &mut next), "{cut}");
        }
        for cut in [at + 1, at + 6, whole.len() - 1] {
            assert_eq!(said("GET", &[&whole[..cut], &whole[cut..]], Then::StaysOpen), Ok((200, body.into())), "{cut}");
        }
    }

    #[test]
    fn chunks_that_break_off_end_with_the_connection() {
        for cut in ["5\r\nhello\r\n", "5\r\nhello\r\n7\r\n, wo", "5\r\nhello\r\n0\r\n", "5\r\nhello\r\nno size\r\n"] {
            let parts = ["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", cut];
            assert_eq!(said("GET", &parts, Then::Closes), Ok((200, "hello".into())), "{cut}");
        }
    }

    #[test]
    fn an_answer_that_names_no_end_is_read_until_the_connection_closes() {
        let parts = ["HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nhello", ", world"];
        assert_eq!(said("GET", &parts, Then::Closes), Ok((200, "hello, world".into())));
        assert_eq!(passed_on("GET", &parts, Then::Closes), (200, "hello, world".into()));
    }

    #[test]
    fn a_stream_is_passed_on_while_it_goes_on() {
        let parts = ["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "9\r\ndata: 1\n\n\r\n"];
        let (told, passes) = streamed("GET", &parts, Then::StaysOpen);
        assert_eq!(told.recv_timeout(PATIENCE).unwrap()["status"], 200);
        assert_eq!(body(std::iter::once(told.recv_timeout(PATIENCE).unwrap())), "data: 1\n\n");
        assert_eq!(told.recv_timeout(PAUSE * 10), Err(mpsc::RecvTimeoutError::Timeout));
        assert!(!passes.is_finished(), "there can be more");
    }

    #[test]
    fn a_connection_that_closes_early_ends_the_wait() {
        assert!(said("GET", &[], Then::Closes).is_err());
        assert!(said("GET", &["HTTP/1.1 200 OK\r\nContent-Le"], Then::Closes).is_err());
        // What came of it is handed on.
        let cut = ["HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nhello"];
        assert_eq!(said("GET", &cut, Then::Closes), Ok((200, "hello".into())));
        assert_eq!(passed_on("GET", &cut, Then::Closes), (200, "hello".into()));
    }
}
