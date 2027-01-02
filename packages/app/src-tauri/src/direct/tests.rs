//! The door, pairing and the way out together: two apps and a library on this computer. The
//! library is a stand-in that answers as agreed and writes down what reached it, and the keys
//! are in memory.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http_body_util::BodyExt;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixListener, UnixStream};
use tokio::sync::{watch, Notify};

use super::door::{Door, Remove};
use super::keys::{Connection, Fingerprint, Identity, KeyStore, MemoryStore, LIBRARIES, LIST};
use super::library::{full, Arriving, Library, NoAnswer, Way};
use super::mark::{test_key, DoorKey, KeyRelay};
use super::pairing::{self, Desk, Event, Message};
use super::reach::{Reach, Said};
use super::{tls, Fault, HERE};

fn run<T>(test: impl Future<Output = T>) -> T {
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let result = runtime.block_on(async { tokio::time::timeout(Duration::from_secs(30), test).await.expect("the test took too long") });
    runtime.shutdown_background(); // without waiting for a slow key store
    result
}

/// Waits for something that happens in another task.
async fn until(mut done: impl FnMut() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it didn't happen");
}

struct Say {
    open: bool,
    code: Option<&'static str>,
    list: String,
    devices: HashMap<String, &'static str>,
    started: bool,
    /// What to answer a device instead of its request.
    instead: Option<(u16, String)>,
    /// How long the next answer about the door takes, after the library has made it up.
    late: Option<Duration>,
    /// How long the library takes before it looks up the next computer.
    looks_up_late: Option<Duration>,
    /// How often it says nothing when it is asked about the door.
    silent: u32,
    /// What it answers instead.
    refuses: Option<u16>,
}

/// Answers on a private socket, as the library does.
struct FakeLibrary {
    path: PathBuf,
    say: Mutex<Say>,
    /// Everything that reached it, as it was on the wire.
    heard: Mutex<Vec<String>>,
}

static NUMBER: AtomicU32 = AtomicU32::new(0);

impl FakeLibrary {
    fn start() -> Arc<Self> {
        let name = format!("3x89-door-{}-{}.sock", std::process::id(), NUMBER.fetch_add(1, Ordering::Relaxed));
        let path = std::env::temp_dir().join(name);
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let say = Say { open: false, code: Some("device-none"), list: "one".into(), devices: HashMap::new(), started: false, instead: None, late: None, looks_up_late: None, silent: 0, refuses: None };
        let library = Arc::new(Self { path, say: Mutex::new(say), heard: Mutex::default() });
        let serve = library.clone();
        tokio::spawn(async move {
            while let Ok((wire, _)) = listener.accept().await {
                tokio::spawn(serve.clone().answer(wire));
            }
        });
        library
    }

    fn allow(&self, device: &Fingerprint) {
        let mut say = self.say.lock().unwrap();
        say.devices.insert(device.as_str().into(), "allowed");
        (say.open, say.code) = (true, None);
    }

    fn set(&self, device: &Fingerprint, state: &'static str) {
        self.say.lock().unwrap().devices.insert(device.as_str().into(), state);
    }

    fn of_devices(&self) -> Vec<String> {
        self.heard.lock().unwrap().iter().filter(|head| head.contains("x-openbook-device")).cloned().collect()
    }

    async fn answer(self: Arc<Self>, mut wire: UnixStream) {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            match wire.read_u8().await {
                Ok(byte) => head.push(byte),
                Err(_) => return,
            }
        }
        let head = String::from_utf8(head).unwrap();
        let header = |name: &str| head.lines().find_map(|line| line.strip_prefix(&format!("{name}: ")).map(str::to_string));
        let mut body = vec![0; header("content-length").map_or(0, |length| length.parse().unwrap())];
        if wire.read_exact(&mut body).await.is_err() {
            return;
        }
        let first: Vec<&str> = head.split("\r\n").next().unwrap().split(' ').collect();
        let (method, target) = (first[0], first[1]);
        self.heard.lock().unwrap().push(format!("{head}{}", String::from_utf8_lossy(&body)));
        let (status, answer) = if let Some(mark) = header("x-openbook-door") {
            let now = mark.split('.').nth(1).unwrap().parse().unwrap();
            assert_eq!(mark, test_key().door_mark(now, method, target, &body), "the door's proof");
            let first = target.starts_with("/api/door/devices/").then(|| self.say.lock().unwrap().looks_up_late.take()).flatten();
            if let Some(first) = first {
                tokio::time::sleep(first).await;
            }
            let (answer, late) = {
                let mut say = self.say.lock().unwrap();
                if target == "/api/door/start" {
                    say.started = true;
                }
                if target == "/api/door" && say.silent > 0 {
                    say.silent -= 1;
                    return;
                }
                let (open, code, list) = (say.open, say.code, say.list.clone());
                let late = (target == "/api/door").then(|| say.late.take()).flatten();
                let answer = match target.strip_prefix("/api/door/devices/") {
                    None if say.refuses.is_some() => (say.refuses.unwrap(), "{}".into()),
                    _ if !say.started => (503, json!({"code": "door-not-started"}).to_string()),
                    Some(device) => (200, json!({"state": say.devices.get(device).unwrap_or(&"unknown"), "id": say.devices.get(device).map(|_| "device-1")}).to_string()),
                    None => (200, json!({"open": open, "code": code, "list": list}).to_string()),
                };
                (answer, late)
            };
            if let Some(late) = late {
                tokio::time::sleep(late).await;
            }
            answer
        } else {
            let mark = header("x-openbook-device").expect("nothing comes without a mark");
            let (device, now) = (mark.split('.').nth(1).unwrap(), mark.split('.').nth(2).unwrap().parse().unwrap());
            let device = Fingerprint::try_from(device.to_string()).unwrap();
            assert_eq!(mark, test_key().device_mark(&device, now, method, target), "the device's proof");
            if target == "/api/live" {
                let _ = wire.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n6\r\ndata:1\r\n").await;
                // Goes on until the device is removed, and is then broken off.
                until(|| self.say.lock().unwrap().devices.get(device.as_str()) != Some(&"allowed")).await;
                return;
            }
            self.say.lock().unwrap().instead.clone().unwrap_or((200, json!({"path": target, "body": String::from_utf8_lossy(&body)}).to_string()))
        };
        let more = "set-cookie: a=b\r\nlocation: /elsewhere\r\nx-openbook-local-create: 1\r\ncontent-type: application/json\r\n";
        let _ = wire.write_all(format!("HTTP/1.1 {status} X\r\n{more}content-length: {}\r\n\r\n{answer}", answer.len()).as_bytes()).await;
    }
}

impl Drop for FakeLibrary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The computer that allows: its door, and what its person is shown.
struct Ada {
    library: Arc<FakeLibrary>,
    relay: KeyRelay,
    door: Arc<Door>,
    store: Arc<MemoryStore>,
    identity: Identity,
    events: Arc<Mutex<Vec<Event>>>,
    removed: Arc<Mutex<Vec<String>>>,
    may_open: watch::Sender<bool>,
    /// The app's own connection doesn't get through, as while the library restarts.
    cut: Arc<AtomicBool>,
}

impl Ada {
    fn start() -> Self {
        Self::with(FakeLibrary::start(), Arc::default())
    }

    fn with(library: Arc<FakeLibrary>, store: Arc<MemoryStore>) -> Self {
        let mut relay = KeyRelay::default();
        let (events, removed): (Arc<Mutex<Vec<Event>>>, Arc<Mutex<Vec<String>>>) = Default::default();
        let cut = Arc::new(AtomicBool::new(false));
        let (heard, gone, way_there, no_way) = (events.clone(), removed.clone(), library.clone(), cut.clone());
        let remove: Remove = Box::new(move |device| {
            let gets_there = !no_way.load(Ordering::SeqCst);
            if gets_there {
                gone.lock().unwrap().push(device);
                way_there.say.lock().unwrap().devices.values_mut().for_each(|state| *state = "removed");
            }
            Box::pin(async move { gets_there })
        });
        let may_open = watch::channel(true).0;
        let identity = Identity::load_or_make(&*store).unwrap();
        let desk = Desk::new(move |event| heard.lock().unwrap().push(event));
        let door = Door::new(identity.clone(), store.clone(), Way::Socket(library.path.clone()), relay.watch(), may_open.subscribe(), desk, remove).unwrap();
        tokio::spawn(door.clone().run());
        relay.handed_over(test_key());
        relay.ready();
        Self { library, relay, door, store, identity, events, removed, may_open, cut }
    }

    async fn port(&self) -> u16 {
        until(|| self.door.port().is_some()).await;
        self.door.port().unwrap()
    }

    /// "Let another computer connect".
    async fn let_in(&self) -> u16 {
        self.door.desk.open("Recipes");
        self.door.look();
        self.port().await
    }

    async fn asked(&self) {
        until(|| matches!(self.events.lock().unwrap().last(), Some(Event::Asks { .. }))).await;
    }

    /// Chooses a person, and the library adds the computer. `heard`: its answer arrives.
    async fn allow_and(&self, heard: bool) -> Result<(), Fault> {
        let library = self.library.clone();
        self.door
            .allow(|_, device, _| async move {
                library.allow(&device);
                heard
            })
            .await
    }

    async fn allow(&self) -> bool {
        self.allow_and(true).await.is_ok()
    }

    fn list(&self) -> Option<String> {
        self.store.get(LIST).unwrap().map(|stored| serde_json::from_str(&stored).unwrap())
    }

    /// The app is started again, with the same library and key store.
    fn again(self) -> Self {
        self.library.say.lock().unwrap().started = false;
        let (library, store) = (self.library.clone(), self.store.clone());
        drop(self);
        Self::with(library, store)
    }
}

/// The computer that connects.
fn ben() -> (Arc<Reach>, Arc<MemoryStore>, Identity) {
    let store = Arc::new(MemoryStore::default());
    let identity = Identity::load_or_make(&*store).unwrap();
    (Reach::new(identity.clone(), store.clone()), store, identity)
}

/// Ben's app, already connected to Ada's.
async fn connected() -> (Ada, Arc<Reach>, Identity, String) {
    let ada = Ada::start();
    let (ben, store, identity) = ben();
    ada.library.allow(&identity.fingerprint);
    let port = ada.port().await;
    remember(&store, &ada.identity.fingerprint, port);
    (ada, ben, identity, "ada".into())
}

fn remember(store: &MemoryStore, fingerprint: &Fingerprint, port: u16) {
    let one = Connection { id: "ada".into(), fingerprint: fingerprint.clone(), computer: "Ada's".into(), library: "Recipes".into(), port };
    store.set(LIBRARIES, &json!([one]).to_string()).unwrap();
}

async fn get(ben: &Reach, path: &str) -> Result<(u16, Value), Fault> {
    let answered = ben.request("ada", "GET", path, &[], String::new()).await?;
    let status = answered.response.status().as_u16();
    let body = answered.response.into_body().collect().await.map_err(|_| Fault::Unreachable)?.to_bytes();
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

// ── Requests ─────────────────────────────────────────────────────────────────

#[test]
fn a_connected_computer_reaches_the_api_and_nothing_of_a_sign_in_goes_along() {
    run(async {
        let (ada, ben, _, id) = connected().await;
        let headers: Vec<(String, String)> = [
            ("Content-Type", "application/json"), ("X-OpenBook-Client", "1"), ("Authorization", "Bearer secret-1"), ("Cookie", "secret-2"),
            ("X-OpenBook-Identity", "secret-3"), ("X-OpenBook-Local", "secret-4"), ("X-OpenBook-Device", "secret-5"), ("X-OpenBook-Guest-Name", "secret-6"),
        ].map(|(name, value)| (name.to_string(), value.to_string())).into();
        let answered = ben.request(&id, "POST", "/api/pages?identity=secret-7&a=1&token=secret-8", &headers, r#"{"x":1}"#.into()).await.unwrap();
        let mut names: Vec<_> = answered.response.headers().keys().map(|name| name.as_str().to_string()).collect();
        names.sort();
        assert_eq!(names, ["content-length", "content-type"]);
        let body = answered.response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), json!({"path": "/api/pages?a=1", "body": "{\"x\":1}"}));
        let heard = ada.library.of_devices();
        assert_eq!(heard.len(), 1);
        assert!(!heard[0].contains("secret") && heard[0].contains("x-openbook-client: 1\r\n") && heard[0].contains("content-length: 7\r\n"));
        // Nothing the door sends can count as the owner's, or as from the web address.
        let all = ada.library.heard.lock().unwrap().join("\n").to_ascii_lowercase();
        for header in ["x-openbook-local", "x-openbook-host", "x-openbook-forwarded", "authorization"] {
            assert!(!all.contains(header), "{header}");
        }
    });
}

/// Writes to the door without the other app's own care.
async fn raw(port: u16, identity: &Identity, request: &str) -> String {
    let config = tls::client(identity, None, tls::LIBRARY).unwrap();
    let wire = TcpStream::connect((HERE, port)).await.unwrap();
    let mut stream = tokio_rustls::TlsConnector::from(config).connect(rustls::pki_types::ServerName::IpAddress(HERE.into()), wire).await.unwrap();
    let _ = stream.write_all(request.as_bytes()).await;
    let mut answer = Vec::new();
    let _ = stream.read_to_end(&mut answer).await;
    String::from_utf8_lossy(&answer).into_owned()
}

#[test]
fn the_door_has_its_own_rules_whatever_the_other_app_sends() {
    run(async {
        let (ada, _, identity, _) = connected().await;
        let port = ada.port().await;
        let end = "Host: x\r\nConnection: close\r\n\r\n";
        for line in ["GET /index.html", "GET /", "GET /api/../x", "GET /api/door", "POST /api/devices", "GET http://x/api/pages", "OPTIONS /api/pages", "TRACE /api/pages", "GET /api/%2e%2e/x", "GET /api/%64evices", "POST /api/%64oor/start"] {
            let answer = raw(port, &identity, &format!("{line} HTTP/1.1\r\n{end}")).await;
            assert!(answer.contains("device-not-here") || answer.starts_with("HTTP/1.1 400"), "{line}: {answer}");
        }
        assert!(raw(port, &identity, &format!("GET /api/pages HTTP/1.1\r\nAccept: a\r\nAccept: b\r\n{end}")).await.contains("device-not-here"));
        assert!(raw(port, &identity, &format!("POST /api/pages HTTP/1.1\r\nContent-Length: 99999999999\r\n{end}")).await.starts_with("HTTP/1.1 413"));
        assert!(ada.library.of_devices().is_empty());

        let sent = "GET /api/pages?token=secret&b=2 HTTP/1.1\r\nAuthorization: secret\r\nX-OpenBook-Local: secret\r\nX-OpenBook-Device: secret\r\nX-OpenBook-Door: secret\r\nX-OpenBook-Forwarded: 1\r\n";
        assert!(raw(port, &identity, &format!("{sent}{end}")).await.starts_with("HTTP/1.1 200"));
        let heard = ada.library.of_devices().join("\n");
        assert!(heard.starts_with("GET /api/pages?b=2 HTTP/1.1\r\n") && !heard.contains("secret") && !heard.contains("forwarded"));
        assert_eq!(heard.matches("x-openbook-device: ").count(), 1);
    });
}

#[test]
fn the_page_reaches_only_connected_computers() {
    run(async {
        let (_ada, ben, ..) = connected().await;
        assert_eq!(ben.request("other", "GET", "/api/pages", &[], String::new()).await.err(), Some(Fault::NotConnected));
        for path in ["/", "/index.html", "//x/api/pages", "http://x/api/pages", "/api/devices"] {
            assert_eq!(get(&ben, path).await.err(), Some(Fault::NotHere), "{path}");
        }
        assert_eq!(ben.request("ada", "CONNECT", "/api/pages", &[], String::new()).await.err(), Some(Fault::NotHere));
    });
}

// ── Who gets in ──────────────────────────────────────────────────────────────

#[test]
fn a_stranger_learns_nothing_and_only_a_removed_computer_is_told() {
    run(async {
        let (ada, ben, identity, _) = connected().await;
        let (_, _, stranger) = self::ben();
        assert_eq!(raw(ada.port().await, &stranger, "GET /api/pages HTTP/1.1\r\nHost: x\r\n\r\n").await, "");
        assert!(ada.library.of_devices().is_empty());
        assert!(get(&ben, "/api/pages").await.is_ok());
        ada.library.set(&identity.fingerprint, "removed");
        let (status, said) = get(&ben, "/api/pages").await.unwrap();
        assert_eq!((status, said["code"].as_str()), (403, Some("device-removed")));
        assert_eq!(ada.library.of_devices().len(), 1, "a removed computer doesn't reach the library");
        // It was the only one, and another is being let in: then it is still told.
        ada.door.desk.open("Recipes");
        {
            let mut say = ada.library.say.lock().unwrap();
            (say.open, say.code) = (false, Some("device-none"));
        }
        assert_eq!(get(&ben, "/api/pages").await.unwrap().1["code"], "device-removed");
        ada.library.set(&identity.fingerprint, "allowed"); // the two answers don't fit together
        assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable));
    });
}

#[test]
fn the_librarys_reasons_are_passed_on_only_as_far_as_they_concern_the_other_computer() {
    run(async {
        let (ada, ben, ..) = connected().await;
        let answers = |status: u16, code: &str| ada.library.say.lock().unwrap().instead = Some((status, json!({"code": code}).to_string()));
        for code in ["device-removed", "device-person-gone", "device-owner-changed"] {
            answers(if code == "device-removed" { 401 } else { 403 }, code);
            let (status, said) = get(&ben, "/api/pages").await.unwrap();
            assert_eq!((status, said["code"].as_str()), (403, Some("device-removed")), "{code}");
        }
        for (status, code) in [(401, "device-mark"), (401, "device-unknown"), (403, "device-owner-signed-out"), (403, "device-no-owner"), (503, "door-not-started")] {
            answers(status, code);
            assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable), "{code}");
        }
        answers(403, "device-not-here");
        assert_eq!(get(&ben, "/api/pages").await.unwrap(), (403, json!({"code": "device-not-here"})));
        answers(404, "x");
        assert_eq!(get(&ben, "/api/pages").await.unwrap().0, 404);
        answers(302, "x");
        assert_eq!(get(&ben, "/api/pages").await.unwrap().0, 502);
    });
}

#[test]
fn an_open_stream_breaks_off_when_the_library_ends_it() {
    run(async {
        let (ada, ben, identity, _) = connected().await;
        let mut answered = ben.request("ada", "GET", "/api/live", &[], String::new()).await.unwrap();
        assert_eq!(answered.response.body_mut().frame().await.unwrap().unwrap().into_data().unwrap(), "data:1");
        ada.library.set(&identity.fingerprint, "removed");
        let end = tokio::time::timeout(Duration::from_secs(1), answered.response.body_mut().frame()).await.expect("within a second");
        assert!(end.unwrap().is_err(), "it looks broken off, not finished");
    });
}

#[test]
fn another_computer_at_the_same_place_gets_nothing() {
    run(async {
        let (ben, store, _) = ben();
        let (_, _, expected) = self::ben();
        let (_, _, thief) = self::ben();
        let listener = TcpListener::bind((HERE, 0)).await.unwrap();
        remember(&store, &expected.fingerprint, listener.local_addr().unwrap().port());
        let config = tls::server(&thief).unwrap();
        let taken = tokio::spawn(async move {
            let (wire, _) = listener.accept().await.unwrap();
            let Ok(mut stream) = tokio_rustls::TlsAcceptor::from(config).accept(wire).await else { return Vec::new() };
            let mut read = Vec::new();
            let _ = stream.read_to_end(&mut read).await;
            read
        });
        assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::OtherComputer));
        assert!(taken.await.unwrap().is_empty(), "nothing was sent to it");
        assert_eq!(ben.connections().await.unwrap()[0].fingerprint, expected.fingerprint, "and it isn't taken over");
    });
}

#[test]
fn another_version_or_an_older_encryption_is_no_connection() {
    run(async {
        let (ada, _, identity, _) = connected().await;
        let port = ada.port().await;
        let name = || rustls::pki_types::ServerName::IpAddress(HERE.into());
        let wire = TcpStream::connect((HERE, port)).await.unwrap();
        let config = tls::client(&identity, None, b"openbook-direct/0").unwrap();
        let error = tokio_rustls::TlsConnector::from(config).connect(name(), wire).await.unwrap_err();
        assert_eq!(tls::fault(&error), Fault::Version);
        // A computer that shows no key of its own.
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let roots = rustls::RootCertStore::empty();
        let mut old = rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
        old.alpn_protocols = vec![tls::LIBRARY.to_vec()];
        let wire = TcpStream::connect((HERE, port)).await.unwrap();
        assert!(tokio_rustls::TlsConnector::from(Arc::new(old)).connect(name(), wire).await.is_err());
        let server = tls::server(&identity).unwrap();
        assert_eq!((server.send_tls13_tickets, server.max_early_data_size, server.session_storage.can_cache()), (0, 0, false));
        // Words that aren't encrypted at all.
        let mut wire = TcpStream::connect((HERE, port)).await.unwrap();
        wire.write_all(b"GET /api/pages HTTP/1.1\r\n\r\n").await.unwrap();
        let mut answer = Vec::new();
        let _ = wire.read_to_end(&mut answer).await;
        assert!(!answer.starts_with(b"HTTP"));
    });
}

#[test]
fn only_so_many_strangers_at_once() {
    run(async {
        let (ada, ben, ..) = connected().await;
        let port = ada.port().await;
        let ended = Arc::new(AtomicU32::new(0));
        let mut silent = tokio::task::JoinSet::new();
        for _ in 0..40 {
            let mut wire = TcpStream::connect((HERE, port)).await.unwrap();
            let ended = ended.clone();
            silent.spawn(async move {
                let _ = wire.read_u8().await;
                ended.fetch_add(1, Ordering::SeqCst);
            });
        }
        // Sixteen places are taken, and everybody else is let go at once.
        until(|| ada.door.free_handshakes() == 0 && ended.load(Ordering::SeqCst) == 40 - 16).await;
        silent.shutdown().await;
        until(|| ada.door.free_handshakes() == 16).await;
        assert!(get(&ben, "/api/pages").await.is_ok());
    });
}

// ── The library comes and goes ───────────────────────────────────────────────

#[test]
fn everything_ends_with_the_library_and_starts_with_the_next_one() {
    run(async {
        let (mut ada, ben, ..) = connected().await;
        let port = ada.port().await;
        let mut live = ben.request("ada", "GET", "/api/live", &[], String::new()).await.unwrap();
        live.response.body_mut().frame().await.unwrap().unwrap();
        ada.relay.gone();
        let end = tokio::time::timeout(Duration::from_secs(1), live.response.body_mut().frame()).await.expect("at once");
        assert!(end.unwrap().is_err());
        until(|| ada.door.port().is_none()).await;
        assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable));

        ada.library.say.lock().unwrap().started = false;
        ada.library.heard.lock().unwrap().clear();
        ada.relay.handed_over(test_key());
        ada.relay.ready();
        assert_eq!(ada.port().await, port, "it is found at the same place");
        let heard: Vec<String> = ada.library.heard.lock().unwrap().iter().map(|head| head.split(" HTTP").next().unwrap().to_string()).collect();
        assert_eq!(heard, ["POST /api/door/start", "GET /api/door"], "before anything is let through, and nothing is sent again");
        assert!(get(&ben, "/api/pages").await.is_ok());
    });
}

#[test]
fn the_door_is_closed_unless_the_library_says_it_may_be_open() {
    run(async {
        let (ada, ben, ..) = connected().await;
        assert!(get(&ben, "/api/pages").await.is_ok());
        for code in ["device-owner-signed-out", "device-no-owner"] {
            ada.door.desk.open("Recipes");
            {
                let mut say = ada.library.say.lock().unwrap();
                (say.open, say.code) = (false, Some(code));
            }
            ada.door.look();
            // Nobody can ask to be let in either.
            until(|| ada.door.port().is_none() && !ada.door.desk.is_open()).await;
            assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable));
        }
    });
}

#[test]
fn without_a_computer_to_let_in_nothing_listens() {
    run(async {
        let ada = Ada::start();
        until(|| ada.library.heard.lock().unwrap().len() >= 2).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(ada.door.port().is_none());
        let port = ada.let_in().await;
        assert!(TcpStream::connect((HERE, port)).await.is_ok());
        ada.door.desk.close();
        ada.door.look();
        until(|| ada.door.port().is_none()).await;
        assert!(TcpStream::connect((HERE, port)).await.is_err());
    });
}

#[test]
fn the_latest_list_is_kept_also_while_the_door_is_closed_and_given_at_the_next_start() {
    run(async {
        let mut ada = Ada::start();
        until(|| ada.list().as_deref() == Some("one")).await;
        ada.library.say.lock().unwrap().list = "two".into();
        ada.door.last_look().await;
        assert!(ada.door.port().is_none());
        assert_eq!(ada.list().as_deref(), Some("two"));
        ada.relay.gone();
        ada.library.heard.lock().unwrap().clear();
        ada.relay.handed_over(test_key());
        ada.relay.ready();
        until(|| !ada.library.heard.lock().unwrap().is_empty()).await;
        let start = ada.library.heard.lock().unwrap()[0].clone();
        assert!(start.contains(r#""list":"two""#) && start.contains(ada.identity.fingerprint.as_str()));
    });
}

#[test]
fn a_list_that_cant_be_kept_closes_the_door() {
    run(async {
        let (ada, ben, ..) = connected().await;
        ada.store.broken.store(true, Ordering::SeqCst);
        ada.library.say.lock().unwrap().list = "two".into();
        ada.door.look();
        until(|| ada.door.port().is_none()).await;
        assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable));
    });
}

#[test]
fn a_key_of_an_earlier_start_is_never_used() {
    run(async {
        let (mut ada, _, identity, _) = connected().await;
        let old: Arc<DoorKey> = ada.door.key().unwrap();
        ada.relay.gone();
        ada.relay.handed_over(test_key());
        ada.relay.ready();
        ada.port().await;
        ada.library.heard.lock().unwrap().clear();
        assert!(ada.door.state(&old).await.is_err());
        assert!(!ada.library.heard.lock().unwrap().iter().any(|head| head.contains(identity.fingerprint.as_str())));
    });
}

/// Ben follows along, and hears when the door cuts him off.
async fn live(ben: &Reach) -> Arriving {
    let mut answered = ben.request("ada", "GET", "/api/live", &[], String::new()).await.unwrap();
    answered.response.body_mut().frame().await.unwrap().unwrap();
    answered.response.into_body()
}

/// Whether nothing happens to it for a while.
async fn goes_on(live: &mut Arriving) -> bool {
    tokio::time::timeout(Duration::from_millis(300), live.frame()).await.is_err()
}

async fn breaks_off(live: &mut Arriving, within: Duration) {
    assert!(tokio::time::timeout(within, live.frame()).await.expect("in time").unwrap().is_err());
}

#[test]
fn one_missing_answer_cuts_nobody_off_and_two_do() {
    run(async {
        let (ada, ben, ..) = connected().await;
        let mut live = live(&ben).await;
        let silent = |times| {
            ada.library.say.lock().unwrap().silent = times;
            ada.library.heard.lock().unwrap().clear();
            ada.door.look();
        };
        let asked = || ada.library.heard.lock().unwrap().iter().filter(|head| head.starts_with("GET /api/door ")).count();
        for _ in 0..2 {
            silent(1);
            until(|| asked() >= 1).await;
            assert!(goes_on(&mut live).await && ada.door.port().is_some());
            // Nobody new gets in on an old answer.
            ada.library.say.lock().unwrap().silent = 1;
            assert_eq!(get(&ben, "/api/pages").await.err(), Some(Fault::Unreachable));
            until(|| asked() >= 3).await; // the door itself again, a second later
            assert!(goes_on(&mut live).await && get(&ben, "/api/pages").await.is_ok());
        }
        silent(2);
        breaks_off(&mut live, Duration::from_secs(3)).await;
        until(|| ada.door.port().is_none()).await;
        assert!(asked() >= 2);
    });
}

#[test]
fn an_answer_that_says_no_closes_the_door_at_once() {
    run(async {
        for status in [401, 403, 503] {
            let (ada, ben, ..) = connected().await;
            let mut live = live(&ben).await;
            ada.library.say.lock().unwrap().refuses = Some(status);
            ada.door.look();
            breaks_off(&mut live, Duration::from_millis(900)).await;
        }
    });
}

#[test]
fn only_silence_counts_as_no_answer() {
    run(async {
        let library = FakeLibrary::start();
        let mut relay = KeyRelay::default();
        relay.handed_over(test_key());
        relay.ready();
        let asks = Library::new(Way::Socket(library.path.clone()), relay.watch());
        let key = asks.key().unwrap();
        let no_answer = || async { asks.state(&key).await.unwrap_err().is::<NoAnswer>() };
        assert!(!no_answer().await, "it wasn't started, and says so");
        library.say.lock().unwrap().refuses = Some(403);
        assert!(!no_answer().await);
        library.say.lock().unwrap().silent = 1;
        assert!(no_answer().await);
        library.say.lock().unwrap().late = Some(Duration::from_secs(20));
        assert!(no_answer().await, "it takes too long");
        std::fs::remove_file(&library.path).unwrap();
        assert!(no_answer().await, "it isn't there");
    });
}

#[test]
fn the_door_stays_closed_while_a_sign_out_waits() {
    run(async {
        let (ada, ben, ..) = connected().await;
        let mut live = live(&ben).await;
        // The library is busy, and would still say that the door may be open.
        ada.library.say.lock().unwrap().late = Some(Duration::from_secs(3));
        ada.door.look();
        until(|| ada.library.say.lock().unwrap().late.is_none()).await;
        ada.may_open.send_replace(false);
        ada.door.look();
        breaks_off(&mut live, Duration::from_millis(500)).await;
        assert!(ada.door.port().is_none());
        // Also after the next start, until the page has said that none waits.
        let library = ada.library.clone();
        let (ada, before) = (ada.again(), library.heard.lock().unwrap().len());
        ada.may_open.send_replace(false);
        ada.door.desk.open("Recipes");
        ada.door.look();
        until(|| library.heard.lock().unwrap().len() >= before + 2 && !ada.door.desk.is_open()).await;
        assert!(ada.door.port().is_none());
        ada.may_open.send_replace(true);
        ada.door.look();
        ben.found_at("ada", ada.port().await).await.unwrap();
        assert!(get(&ben, "/api/pages").await.is_ok());
    });
}

// ── Letting a computer in ────────────────────────────────────────────────────

#[test]
fn two_people_agree_and_then_it_opens() {
    run(async {
        let ada = Ada::start();
        let (ben, _, _) = ben();
        let port = ada.let_in().await;
        let shown = ben.ask(port).await.unwrap();
        assert_eq!((shown.library.as_str(), shown.number.len()), ("Recipes", 6));
        ada.asked().await;
        assert!(ada.door.desk.check(&shown.number).unwrap().right);
        assert!(ada.allow().await);
        assert_eq!(ben.said().await, Ok(Said::Connected));
        assert!(ben.connections().await.unwrap().is_empty(), "not before Ben's person agrees");
        let one = ben.confirm(true).await.unwrap();
        assert_eq!((one.fingerprint.clone(), one.library.as_str()), (ada.identity.fingerprint.clone(), "Recipes"));
        until(|| !ada.door.desk.is_open()).await; // one computer per window
        assert!(ada.events.lock().unwrap().iter().any(|event| matches!(event, Event::Connected { .. })));
        assert!(ben.request(&one.id, "GET", "/api/pages", &[], String::new()).await.is_ok());
        assert!(ada.removed.lock().unwrap().is_empty());
        // The page on either side hears of the number or of a key only what it has to.
        let heard = serde_json::to_string(&*ada.events.lock().unwrap()).unwrap();
        assert!(!heard.contains(&shown.number));
    });
}

#[test]
fn a_no_or_no_answer_removes_it_on_both_sides() {
    run(async {
        for answer in [Some(false), None] {
            let ada = Ada::start();
            let (ben, ..) = ben();
            let shown = ben.ask(ada.let_in().await).await.unwrap();
            ada.asked().await;
            ada.door.desk.check(&shown.number);
            assert!(ada.allow().await);
            assert_eq!(ben.said().await, Ok(Said::Connected));
            match answer {
                Some(yes) => assert!(ben.confirm(yes).await.is_err()),
                None => ben.stop_asking(), // the window was closed, or the app
            }
            until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
            assert!(ben.connections().await.unwrap().is_empty());
        }
    });
}

#[test]
fn a_wrong_number_tells_ben_and_the_next_try_has_a_new_one() {
    run(async {
        let ada = Ada::start();
        let (ben, ..) = ben();
        let port = ada.let_in().await;
        let mut numbers = Vec::new();
        for left in [2, 1, 0] {
            let shown = ben.ask(port).await.unwrap();
            ada.asked().await;
            let wrong = if shown.number == "000000" { "000001" } else { "000000" };
            assert_eq!(ada.door.desk.check(wrong).unwrap().left, left);
            assert_eq!(ben.said().await, Ok(if left == 0 { Said::TooManyTries } else { Said::WrongNumber }));
            numbers.push(shown.number);
            until(|| left == 0 || matches!(ada.events.lock().unwrap().last(), Some(Event::Asks { .. } | Event::Left))).await;
            tokio::time::sleep(Duration::from_millis(50)).await;
            ada.events.lock().unwrap().clear();
        }
        assert!(numbers[0] != numbers[1] || numbers[1] != numbers[2]);
        until(|| ada.door.port().is_none()).await;
        assert!(ben.ask(port).await.is_err());
        assert!(ada.removed.lock().unwrap().is_empty());
    });
}

#[test]
fn while_nobody_is_let_in_a_computer_that_asks_learns_nothing() {
    run(async {
        let (ada, ..) = connected().await;
        let (ben, ..) = ben();
        assert_eq!(ben.ask(ada.port().await).await, Err(Fault::NotOpen));
        assert!(ada.events.lock().unwrap().is_empty());
    });
}

#[test]
fn a_program_in_between_makes_the_numbers_differ() {
    run(async {
        let ada = Ada::start();
        let port = ada.let_in().await;
        let (ben, ..) = ben();
        let (_, _, thief) = self::ben();
        // It speaks to both with a key of its own and passes every word on as it is, or with
        // what it has to change for its own key to be accepted.
        let listener = TcpListener::bind((HERE, 0)).await.unwrap();
        let between = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (wire, _) = listener.accept().await.unwrap();
            let mut to_ben = tokio_rustls::TlsAcceptor::from(tls::server(&thief).unwrap()).accept(wire).await.unwrap();
            let wire = TcpStream::connect((HERE, port)).await.unwrap();
            let config = tls::client(&thief, None, tls::PAIRING).unwrap();
            let mut to_ada = tokio_rustls::TlsConnector::from(config).connect(rustls::pki_types::ServerName::IpAddress(HERE.into()), wire).await.unwrap();
            let Message::Ask { .. } = pairing::receive(&mut to_ben).await.unwrap() else { panic!() };
            let (value, computer) = (pairing::fresh_value().unwrap(), "Ben's".to_string());
            let commitment = pairing::commitment(&thief.fingerprint, &value, &computer);
            pairing::send(&mut to_ada, &Message::Ask { commitment }).await.unwrap();
            let offer = pairing::receive(&mut to_ada).await.unwrap();
            pairing::send(&mut to_ben, &offer).await.unwrap();
            let Message::Show { .. } = pairing::receive(&mut to_ben).await.unwrap() else { panic!() };
            pairing::send(&mut to_ada, &Message::Show { value, computer }).await.unwrap();
            let refused = pairing::receive(&mut to_ada).await.unwrap();
            pairing::send(&mut to_ben, &refused).await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        let shown = ben.ask(between).await.unwrap();
        ada.asked().await;
        assert!(!ada.door.desk.check(&shown.number).unwrap().right);
        assert_eq!(ben.said().await, Ok(Said::WrongNumber));
    });
}

#[test]
fn showing_something_else_than_was_committed_to_ends_it() {
    run(async {
        let ada = Ada::start();
        let port = ada.let_in().await;
        let (_, _, thief) = self::ben();
        let wire = TcpStream::connect((HERE, port)).await.unwrap();
        let config = tls::client(&thief, None, tls::PAIRING).unwrap();
        let mut stream = tokio_rustls::TlsConnector::from(config).connect(rustls::pki_types::ServerName::IpAddress(HERE.into()), wire).await.unwrap();
        pairing::send(&mut stream, &Message::Ask { commitment: pairing::commitment(&thief.fingerprint, "aa", "x") }).await.unwrap();
        assert!(matches!(pairing::receive(&mut stream).await.unwrap(), Message::Offer { .. }));
        pairing::send(&mut stream, &Message::Show { value: "ab".into(), computer: "x".into() }).await.unwrap();
        assert!(pairing::receive(&mut stream).await.is_err());
        assert!(ada.events.lock().unwrap().is_empty(), "its person is never asked");
    });
}

#[test]
fn a_library_that_only_claims_to_be_allowed_isnt_opened() {
    run(async {
        let (ben, store, _) = ben();
        let (_, _, thief) = self::ben();
        let listener = TcpListener::bind((HERE, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let liar = tokio::spawn(async move {
            let (wire, _) = listener.accept().await.unwrap();
            let mut stream = tokio_rustls::TlsAcceptor::from(tls::server(&thief).unwrap()).accept(wire).await.unwrap();
            pairing::receive(&mut stream).await.unwrap();
            let offer = Message::Offer { value: "00".into(), library: "Recipes".into(), computer: "Ada's".into() };
            pairing::send(&mut stream, &offer).await.unwrap();
            pairing::receive(&mut stream).await.unwrap();
            pairing::send(&mut stream, &Message::Allowed).await.unwrap();
            pairing::send(&mut stream, &Message::Done).await.unwrap();
            pairing::receive(&mut stream).await.unwrap()
        });
        ben.ask(port).await.unwrap();
        assert_eq!(ben.said().await, Ok(Said::Connected), "it says so, and Ben's person is asked");
        assert!(ben.connections().await.unwrap().is_empty() && store.get(LIBRARIES).unwrap().is_none());
        // Ada's screen doesn't say "connected".
        assert!(ben.confirm(false).await.is_err());
        assert!(ben.connections().await.unwrap().is_empty());
        drop(liar);
    });
}

// ── Between Allow and the other person's yes ─────────────────────────────────

/// Ada pressed Allow, and Ben's app asks whether her screen says so.
async fn allowed() -> (Ada, Arc<Reach>, Identity) {
    let ada = Ada::start();
    let (ben, _, identity) = ben();
    let shown = ben.ask(ada.let_in().await).await.unwrap();
    ada.asked().await;
    ada.door.desk.check(&shown.number);
    assert!(ada.allow().await);
    assert_eq!(ben.said().await, Ok(Said::Connected));
    (ada, ben, identity)
}

fn connected_event(ada: &Ada) -> bool {
    ada.events.lock().unwrap().iter().any(|event| matches!(event, Event::Connected { .. }))
}

#[test]
fn stop_after_allow_takes_it_back_also_when_a_new_window_is_open() {
    run(async {
        let (ada, ben, _) = allowed().await;
        ada.door.desk.close();
        ada.door.desk.open("Recipes");
        assert!(ben.confirm(true).await.is_err());
        until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
        assert!(ada.door.desk.is_open(), "the new window has nothing to do with it");
        assert!(!connected_event(&ada) && ben.connections().await.unwrap().is_empty());
    });
}

#[test]
fn after_ten_minutes_or_a_sleep_a_yes_comes_too_late() {
    run(async {
        for earlier in [660, 60] {
            let (ada, ben, _) = allowed().await;
            ada.door.desk.earlier(Duration::from_secs(earlier));
            assert!(ben.confirm(true).await.is_err());
            until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
            assert!(!connected_event(&ada));
        }
    });
}

#[test]
fn one_that_wasnt_confirmed_before_the_app_ended_never_connects() {
    run(async {
        for quits in [true, false] {
            let (ada, ben, identity) = allowed().await;
            ada.cut.store(true, Ordering::SeqCst); // nothing gets to the library any more
            if quits {
                ada.door.last_look().await;
                assert!(!ada.door.desk.is_open());
            }
            let ada = ada.again();
            ada.cut.store(true, Ordering::SeqCst);
            let port = ada.let_in().await;
            assert_eq!(raw(port, &identity, "GET /api/pages HTTP/1.1\r\nHost: x\r\n\r\n").await, "");
            ada.cut.store(false, Ordering::SeqCst);
            ada.door.look();
            until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
            assert!(ada.library.of_devices().is_empty() && ben.connections().await.unwrap().is_empty());
        }
    });
}

#[test]
fn a_lost_answer_to_adding_leaves_nobody_behind() {
    run(async {
        let ada = Ada::start();
        let (ben, _, identity) = ben();
        let shown = ben.ask(ada.let_in().await).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        assert_eq!(ada.allow_and(false).await, Err(Fault::NotAdded));
        ada.door.look();
        // The person can choose again. Nothing is taken out while they are still at it.
        assert!(ada.door.desk.choose().is_some() && ada.removed.lock().unwrap().is_empty());
        ben.stop_asking();
        until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
        assert_eq!(ada.library.say.lock().unwrap().devices[identity.fingerprint.as_str()], "removed");
    });
}

#[test]
fn a_computer_that_was_connected_before_stays_if_the_library_doesnt_add_it_again() {
    run(async {
        let (ada, ben, identity, _) = connected().await;
        let port = ada.let_in().await;
        let shown = ben.ask(port).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        assert_eq!(ada.door.allow(|_, _, _| async { false }).await, Err(Fault::NotAdded));
        ben.stop_asking();
        until(|| ada.store.get("unconfirmed").unwrap().as_deref() == Some("[]")).await;
        assert!(ada.removed.lock().unwrap().is_empty());
        assert_eq!(ada.library.say.lock().unwrap().devices[identity.fingerprint.as_str()], "allowed");
        assert!(get(&ben, "/api/pages").await.is_ok());
    });
}

// ── The key store ────────────────────────────────────────────────────────────

#[test]
fn an_older_answer_never_replaces_a_newer_list() {
    run(async {
        let ada = Ada::start();
        until(|| ada.list().as_deref() == Some("one")).await;
        let key = ada.door.key().unwrap();
        ada.library.say.lock().unwrap().late = Some(Duration::from_millis(300));
        let door = ada.door.clone();
        let old = key.clone();
        let late = tokio::spawn(async move { door.state(&old).await.unwrap() });
        until(|| ada.library.say.lock().unwrap().late.is_none()).await;
        ada.library.say.lock().unwrap().list = "two".into();
        ada.door.state(&key).await.unwrap();
        assert_eq!(ada.list().as_deref(), Some("two"));
        assert_eq!(late.await.unwrap().list.as_deref(), Some("two"), "it was asked again");
        assert_eq!(ada.list().as_deref(), Some("two"));
    });
}

#[test]
fn a_slow_key_store_holds_up_neither_the_others_nor_quitting() {
    // One thread, so that anything that blocks it would be seen.
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        let ada = Ada::start();
        until(|| ada.list().as_deref() == Some("one")).await;
        ada.store.slow.store(3_000, Ordering::SeqCst);
        ada.library.say.lock().unwrap().list = "two".into();
        let start = std::time::Instant::now();
        let ticks = async {
            let mut ticks = 0;
            loop {
                tokio::time::sleep(Duration::from_millis(50)).await;
                ticks += 1;
                if start.elapsed() > Duration::from_millis(900) {
                    return ticks;
                }
            }
        };
        let (ticks, ()) = futures_util::future::join(ticks, ada.door.last_look()).await;
        assert!(start.elapsed() < Duration::from_millis(2_500), "one second at most, and not as long as the store takes");
        assert!(ticks > 3, "others went on meanwhile");
        // What was begun is finished.
        until(|| ada.list().as_deref() == Some("two")).await;
    });
}

#[test]
fn one_that_says_nothing_keeps_nobody_from_asking() {
    run(async {
        let ada = Ada::start();
        let port = ada.let_in().await;
        let (_, _, other) = ben();
        let mut held = Vec::new();
        for says in [None, Some(Message::Ask { commitment: "x".into() })] {
            let config = tls::client(&other, None, tls::PAIRING).unwrap();
            let wire = TcpStream::connect((HERE, port)).await.unwrap();
            let mut stream = tokio_rustls::TlsConnector::from(config).connect(rustls::pki_types::ServerName::IpAddress(HERE.into()), wire).await.unwrap();
            if let Some(says) = says {
                pairing::send(&mut stream, &says).await.unwrap();
                pairing::receive_soon(&mut stream).await.unwrap();
            }
            held.push(stream);
        }
        let (ben, ..) = ben();
        let shown = ben.ask(port).await.unwrap();
        ada.asked().await;
        assert!(ada.door.desk.check(&shown.number).unwrap().right);
        // What they begin with isn't what they show.
        pairing::send(&mut held[1], &Message::Show { value: "y".into(), computer: "z".into() }).await.unwrap();
        assert!(pairing::receive_soon(&mut held[1]).await.is_err());
        assert!(ada.allow().await);
        assert_eq!(ben.said().await, Ok(Said::Connected));
    });
}

#[test]
fn nobody_gets_in_before_their_persons_yes_also_while_allow_is_pressed() {
    run(async {
        let ada = Ada::start();
        ada.library.allow(&self::ben().2.fingerprint); // the door is open for another computer
        let (ben, _, identity) = ben();
        let port = ada.let_in().await;
        let shown = ben.ask(port).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        ada.library.say.lock().unwrap().looks_up_late = Some(Duration::from_millis(600));
        let early = identity.clone();
        let early = tokio::spawn(async move { raw(port, &early, "GET /api/pages HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").await });
        until(|| ada.library.say.lock().unwrap().looks_up_late.is_none()).await;
        assert!(ada.allow().await);
        assert_eq!(early.await.unwrap(), "");
        assert!(ada.library.of_devices().is_empty());
        assert_eq!(ben.said().await, Ok(Said::Connected));
        let one = ben.confirm(true).await.unwrap();
        assert!(ben.request(&one.id, "GET", "/api/pages", &[], String::new()).await.is_ok());
    });
}

/// Ben's person says yes, and something happens while the key store is being written.
async fn goes_wrong_at_the_yes(takes: u64, what: impl FnOnce(&mut Ada)) {
    let (mut ada, ben, _) = allowed().await;
    ada.store.slow.store(takes, Ordering::SeqCst);
    let says = ben.clone();
    let yes = tokio::spawn(async move { says.confirm(true).await });
    until(|| ada.store.slow.load(Ordering::SeqCst) == 0).await;
    what(&mut ada);
    assert!(yes.await.unwrap().is_err());
    until(|| *ada.removed.lock().unwrap() == ["device-1"]).await;
    until(|| ada.store.get("unconfirmed").unwrap().as_deref() == Some("[]")).await;
    assert!(!connected_event(&ada) && ben.connections().await.unwrap().is_empty());
}

#[test]
fn a_slow_key_store_at_the_yes_leaves_nobody_behind() {
    run(goes_wrong_at_the_yes(5_500, |_| ()));
}

#[test]
fn a_sign_out_or_a_restart_at_the_yes_leaves_nobody_behind() {
    run(async {
        goes_wrong_at_the_yes(500, |ada| {
            ada.may_open.send_replace(false);
        })
        .await;
        goes_wrong_at_the_yes(500, |ada| {
            ada.relay.gone();
            ada.library.say.lock().unwrap().started = false;
            ada.relay.handed_over(test_key());
            ada.relay.ready();
        })
        .await;
    });
}

#[test]
fn one_that_asks_again_isnt_taken_for_the_one_from_before() {
    run(async {
        let (ada, ben, _) = allowed().await;
        ada.cut.store(true, Ordering::SeqCst);
        ben.stop_asking(); // it has to be taken out again, and can't be yet
        until(|| ada.door.desk.free().is_some()).await;
        ada.library.say.lock().unwrap().looks_up_late = Some(Duration::from_millis(1_500));
        ada.cut.store(false, Ordering::SeqCst);
        ada.door.look();
        until(|| ada.library.say.lock().unwrap().looks_up_late.is_none()).await;
        let after = tokio::time::Instant::now() + Duration::from_millis(1_800);
        let shown = ben.ask(ada.door.port().unwrap()).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        assert!(ada.allow().await);
        assert_eq!(ben.said().await, Ok(Said::Connected));
        tokio::time::sleep_until(after).await;
        assert!(ada.removed.lock().unwrap().is_empty());
        assert!(ada.store.get("unconfirmed").unwrap().unwrap().contains("fingerprint"), "it is still not confirmed");
        let one = ben.confirm(true).await.unwrap();
        assert!(ben.request(&one.id, "GET", "/api/pages", &[], String::new()).await.is_ok());
        assert!(ada.removed.lock().unwrap().is_empty());
    });
}

#[test]
fn a_hanging_key_store_doesnt_keep_the_door_from_heeding_the_library() {
    run(async {
        let ada = Ada::start();
        ada.library.allow(&self::ben().2.fingerprint); // the door is open for another computer
        let (ben, ..) = ben();
        let shown = ben.ask(ada.let_in().await).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        ada.store.slow.store(25_000, Ordering::SeqCst);
        let (door, library) = (ada.door.clone(), ada.library.clone());
        tokio::spawn(async move {
            let add = |_, device: Fingerprint, _| async move {
                library.allow(&device);
                true
            };
            door.allow(add).await
        });
        until(|| ada.store.slow.load(Ordering::SeqCst) == 0).await;
        ada.door.look();
        tokio::time::sleep(Duration::from_millis(200)).await; // now it waits for the key store
        ada.library.say.lock().unwrap().refuses = Some(403);
        ada.door.look();
        let closed = async {
            while ada.door.port().is_some() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(8), closed).await.expect("it goes on without the key store");
    });
}

// ── Several libraries ────────────────────────────────────────────────────────

/// A computer that lets others connect and then says nothing. Counts who is connected.
async fn stands_still() -> (Connection, Arc<AtomicU32>) {
    let (_, _, identity) = ben();
    let listener = TcpListener::bind((HERE, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = tls::server(&identity).unwrap();
    let here = Arc::new(AtomicU32::new(0));
    let count = here.clone();
    tokio::spawn(async move {
        while let Ok((wire, _)) = listener.accept().await {
            let (acceptor, count) = (tokio_rustls::TlsAcceptor::from(config.clone()), count.clone());
            tokio::spawn(async move {
                let mut stream = acceptor.accept(wire).await.unwrap();
                count.fetch_add(1, Ordering::SeqCst);
                let _ = stream.read_to_end(&mut Vec::new()).await;
                count.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    (Connection { id: "still".into(), fingerprint: identity.fingerprint, computer: "Cleo's".into(), library: "Work".into(), port }, here)
}

/// Ben is connected to Ada's library and to the one that stands still.
async fn two_libraries() -> (Ada, Arc<Reach>, Arc<AtomicU32>) {
    let ada = Ada::start();
    let (ben, store, identity) = ben();
    ada.library.allow(&identity.fingerprint);
    let (still, here) = stands_still().await;
    let first = Connection { id: "ada".into(), fingerprint: ada.identity.fingerprint.clone(), computer: "Ada's".into(), library: "Recipes".into(), port: ada.port().await };
    store.set(LIBRARIES, &json!([first, still]).to_string()).unwrap();
    (ada, ben, here)
}

#[test]
fn a_library_that_stands_still_holds_up_none_of_the_others() {
    run(async {
        let (_ada, ben, here) = two_libraries().await;
        for _ in 0..40 {
            let ben = ben.clone();
            tokio::spawn(async move { ben.request("still", "GET", "/api/pages", &[], String::new()).await.map(|_| ()) });
        }
        until(|| here.load(Ordering::SeqCst) == 24).await;
        let answer = tokio::time::timeout(Duration::from_secs(3), get(&ben, "/api/pages")).await.expect("it has places of its own");
        assert!(answer.is_ok());
        assert_eq!(here.load(Ordering::SeqCst), 24, "no more than that at once");
    });
}

#[test]
fn an_answer_has_to_begin_in_time_and_can_then_go_on() {
    run(async {
        let (_ada, mut ben, here) = two_libraries().await;
        Arc::get_mut(&mut ben).unwrap().answer_time = Duration::from_millis(500);
        let mut live = live(&ben).await;
        let asked = ben.request("still", "GET", "/api/pages", &[], String::new());
        let answer = tokio::time::timeout(Duration::from_secs(3), asked).await.expect("it is given up");
        assert_eq!(answer.err(), Some(Fault::Unreachable));
        until(|| here.load(Ordering::SeqCst) == 0).await; // and not kept open
        for _ in 0..2 {
            assert!(goes_on(&mut live).await);
        }
    });
}

#[test]
fn a_slow_lookup_doesnt_keep_the_door_from_heeding_the_library() {
    run(async {
        let (ada, ben, ..) = connected().await;
        let mut live = live(&ben).await;
        // Somebody else was added and never confirmed, and can't be taken out yet.
        let (cleo, ..) = self::ben();
        let shown = cleo.ask(ada.let_in().await).await.unwrap();
        ada.asked().await;
        ada.door.desk.check(&shown.number);
        ada.cut.store(true, Ordering::SeqCst);
        assert!(ada.allow().await);
        cleo.stop_asking();
        until(|| ada.door.desk.free().is_some()).await;
        ada.library.say.lock().unwrap().looks_up_late = Some(Duration::from_secs(4));
        ada.door.look();
        until(|| ada.library.say.lock().unwrap().looks_up_late.is_none()).await;
        ada.library.say.lock().unwrap().refuses = Some(403);
        ada.door.look();
        breaks_off(&mut live, Duration::from_millis(1_500)).await;
    });
}

// ── Requests that were given up ──────────────────────────────────────────────

const SAVE: usize = 20 * 1024 * 1024;

/// The other end of one request, which reads nothing until it is told to.
struct ReadsLate {
    reached: AtomicBool,
    go: Notify,
}

/// Begins an answer before the request has been read. An answer to nothing would be a fault, so
/// the request has to have begun.
async fn answer_early(wire: &mut (impl AsyncWrite + Unpin)) {
    wire.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\n").await.unwrap();
    wire.flush().await.unwrap();
}

impl ReadsLate {
    /// How much came over the wire in the end, when the connection was closed.
    async fn read(&self, mut wire: impl AsyncRead + Unpin) -> usize {
        self.reached.store(true, Ordering::SeqCst);
        self.go.notified().await;
        let mut all = Vec::new();
        let _ = wire.read_to_end(&mut all).await;
        all.len()
    }

    async fn got(&self, reading: tokio::task::JoinHandle<usize>) -> usize {
        tokio::time::sleep(Duration::from_millis(100)).await;
        self.go.notify_one();
        tokio::time::timeout(Duration::from_secs(5), reading).await.expect("the connection is closed").unwrap()
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum GivenUp {
    Limit,
    Cancelled,
    AnswerDropped,
}

#[test]
fn the_connection_of_a_save_that_was_given_up_ends_with_it() {
    run(async {
        for how in [GivenUp::Limit, GivenUp::Cancelled, GivenUp::AnswerDropped] {
            let ((mut ben, store, _), (_, _, other)) = (ben(), ben());
            let time = Duration::from_millis(if how == GivenUp::Limit { 500 } else { 20_000 });
            let reach = Arc::get_mut(&mut ben).unwrap();
            (reach.answer_time, reach.slowest) = (time, u64::MAX);
            let listener = TcpListener::bind((HERE, 0)).await.unwrap();
            remember(&store, &other.fingerprint, listener.local_addr().unwrap().port());
            let late = Arc::new(ReadsLate { reached: AtomicBool::new(false), go: Notify::new() });
            let side = late.clone();
            let reading = tokio::spawn(async move {
                let wire = listener.accept().await.unwrap().0;
                let mut wire = tokio_rustls::TlsAcceptor::from(tls::server(&other).unwrap()).accept(wire).await.unwrap();
                if how == GivenUp::AnswerDropped {
                    wire.get_ref().0.peek(&mut [0]).await.unwrap(); // the request has begun to come
                    answer_early(&mut wire).await;
                }
                side.read(wire.into_inner().0).await // as it is on the wire, so that nothing is missed
            });
            let asked = tokio::spawn(async move { ben.request("ada", "POST", "/api/pages", &[], "x".repeat(SAVE)).await.map(drop) });
            until(|| late.reached.load(Ordering::SeqCst)).await;
            match how {
                GivenUp::Limit => assert_eq!(asked.await.unwrap(), Err(Fault::Unreachable)),
                GivenUp::Cancelled => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    asked.abort();
                }
                GivenUp::AnswerDropped => assert_eq!(asked.await.unwrap(), Ok(())),
            }
            let got = late.got(reading).await;
            assert!(got < SAVE, "{how:?}: {got}");
        }
    });
}

#[test]
fn a_save_that_was_given_up_doesnt_reach_the_library_later() {
    run(async {
        let mut relay = KeyRelay::default();
        relay.handed_over(test_key());
        relay.ready();
        for answers in [false, true] {
            let path = std::env::temp_dir().join(format!("3x89-late-{}-{answers}.sock", std::process::id()));
            let _ = std::fs::remove_file(&path);
            let listener = UnixListener::bind(&path).unwrap();
            let late = Arc::new(ReadsLate { reached: AtomicBool::new(false), go: Notify::new() });
            let side = late.clone();
            let reading = tokio::spawn(async move {
                let mut wire = listener.accept().await.unwrap().0;
                if answers {
                    wire.readable().await.unwrap(); // the request has begun to come
                    answer_early(&mut wire).await;
                }
                side.read(wire).await
            });
            let library = Library::new(Way::Socket(path.clone()), relay.watch());
            let request = hyper::Request::post("/api/pages").body(full("x".repeat(SAVE))).unwrap();
            let device = self::ben().2.fingerprint;
            let key = library.key().unwrap();
            let limit = Duration::from_millis(if answers { 20_000 } else { 500 });
            let asked = tokio::time::timeout(limit, library.as_device(&key, &device, request)).await;
            assert_eq!(matches!(asked, Ok(Ok(_))), answers);
            drop(asked);
            let got = late.got(reading).await;
            assert!(got < SAVE, "{answers}: {got}");
            let _ = std::fs::remove_file(&path);
        }
    });
}
