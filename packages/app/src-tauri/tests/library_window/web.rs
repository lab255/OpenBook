//! Stands in for the whole web, on this computer only: a proxy that answers for every
//! address itself and writes down which ones were asked for.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use block2::DynBlock;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{class, ffi, msg_send, sel};
use objc2_foundation::NSInteger;
use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};

/// One request for a page or a file.
pub struct Ask {
    pub host: String,
    pub path: String,
    pub cookie: String,
}

#[derive(Default)]
pub struct Answer {
    /// What follows `HTTP/1.1`, without the length. Empty: it breaks off without an answer.
    pub head: String,
    pub text: String,
    /// It breaks off a while after the text, though more was announced.
    pub cut: bool,
}

pub struct Web {
    port: u16,
    seen: Arc<Mutex<Seen>>,
}

#[derive(Default)]
struct Seen {
    asked: Vec<String>,
    came_from: Vec<String>,
}

impl Web {
    pub fn start(answer: fn(&Ask) -> Answer) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let (port, seen) = (listener.local_addr().unwrap().port(), Arc::new(Mutex::new(Seen::default())));
        let (tls, writes) = (certificate(), seen.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (tls, writes) = (tls.clone(), writes.clone());
                std::thread::spawn(move || serve(stream, tls, &writes, answer));
            }
        });
        Self { port, seen }
    }

    /// Every connection so far, as `host:port`.
    pub fn asked(&self) -> Vec<String> {
        self.seen.lock().unwrap().asked.clone()
    }

    /// What WebKit said about who sent it to the library, for every page there so far.
    pub fn came_from(&self) -> Vec<String> {
        self.seen.lock().unwrap().came_from.clone()
    }

    /// From now on every page that this program makes finds the stand-in instead of the web.
    pub fn instead_of_the_web(&self) {
        PROXY.set(self.port).unwrap();
        let stores = class!(WKWebsiteDataStore);
        let (kept, not_kept) = (stores.class_method(sel!(dataStoreForIdentifier:)).unwrap(), stores.class_method(sel!(nonPersistentDataStore)).unwrap());
        REAL.set([kept.implementation(), not_kept.implementation()]).unwrap();
        // SAFETY: the functions have the signatures of the methods.
        unsafe {
            kept.set_implementation(std::mem::transmute::<*const (), Imp>(a_kept_store as *const ()));
            not_kept.set_implementation(std::mem::transmute::<*const (), Imp>(a_store as *const ()));
        }
    }
}

static PROXY: OnceLock<u16> = OnceLock::new();
static REAL: OnceLock<[Imp; 2]> = OnceLock::new();

extern "C-unwind" fn a_kept_store(class: &AnyClass, name: Sel, id: *mut AnyObject) -> *mut AnyObject {
    // SAFETY: the method's own signature.
    let real: extern "C-unwind" fn(&AnyClass, Sel, *mut AnyObject) -> *mut AnyObject = unsafe { std::mem::transmute(REAL.get().unwrap()[0]) };
    with_proxy(real(class, name, id))
}

extern "C-unwind" fn a_store(class: &AnyClass, name: Sel) -> *mut AnyObject {
    // SAFETY: the method's own signature.
    let real: extern "C-unwind" fn(&AnyClass, Sel) -> *mut AnyObject = unsafe { std::mem::transmute(REAL.get().unwrap()[1]) };
    with_proxy(real(class, name))
}

fn with_proxy(store: *mut AnyObject) -> *mut AnyObject {
    #[link(name = "Network", kind = "framework")]
    extern "C" {
        fn nw_endpoint_create_host(host: *const i8, port: *const i8) -> *mut AnyObject;
        fn nw_proxy_config_create_http_connect(proxy: *mut AnyObject, tls: *mut AnyObject) -> *mut AnyObject;
    }
    let port = std::ffi::CString::new(PROXY.get().unwrap().to_string()).unwrap();
    // SAFETY: documented calls; WebKit has the last one since macOS 14.
    unsafe {
        let proxy = nw_proxy_config_create_http_connect(nw_endpoint_create_host(c"127.0.0.1".as_ptr(), port.as_ptr()), std::ptr::null_mut());
        let proxies: *mut AnyObject = msg_send![class!(NSArray), arrayWithObject: proxy];
        let _: () = msg_send![store, setProxyConfigurations: proxies];
    }
    store
}

/// Made for this run, and trusted by nobody.
fn certificate() -> Arc<ServerConfig> {
    let made = Command::new("/usr/bin/openssl")
        .args("req -x509 -newkey rsa:2048 -nodes -days 2 -addext basicConstraints=CA:FALSE -subj /CN=recipes.book.cloud -keyout /dev/stdout -out /dev/stdout".split(' '))
        .output()
        .unwrap();
    let (key, certificate) = (PrivateKeyDer::from_pem_slice(&made.stdout).unwrap(), CertificateDer::from_pem_slice(&made.stdout).unwrap());
    let config = ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap();
    Arc::new(config.with_no_client_auth().with_single_cert(vec![certificate], key).unwrap())
}

/// The head of a request.
fn head(stream: &mut impl Read) -> Option<Vec<String>> {
    let lines = BufReader::with_capacity(1, stream).lines().map_while(Result::ok).take_while(|line| !line.is_empty());
    Some(lines.collect()).filter(|head: &Vec<String>| !head.is_empty())
}

fn target(head: &[String]) -> Option<String> {
    head.first()?.split(' ').nth(1).map(String::from)
}

fn serve(mut stream: TcpStream, tls: Arc<ServerConfig>, seen: &Mutex<Seen>, answer: fn(&Ask) -> Answer) -> Option<()> {
    stream.set_read_timeout(Some(Duration::from_secs(20))).ok()?;
    let to = target(&head(&mut stream)?)?;
    seen.lock().unwrap().asked.push(to.clone());
    stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").ok()?;
    let mut stream = StreamOwned::new(ServerConnection::new(tls).ok()?, stream);
    let asks = head(&mut stream)?;
    let field = |name: &str| asks.iter().find_map(|line| line.split_once(": ").filter(|(field, _)| field.eq_ignore_ascii_case(name))).map(|(_, value)| value.to_string());
    if field("Sec-Fetch-Dest").as_deref() == Some("document") {
        seen.lock().unwrap().came_from.push(field("Sec-Fetch-Site").unwrap_or_default());
    }
    let ask = Ask { host: to.split(':').next()?.into(), path: target(&asks)?, cookie: field("Cookie").unwrap_or_default() };
    let Answer { head, text, cut } = answer(&ask);
    if head.is_empty() {
        return None;
    }
    let length = if cut { text.len() + 1000 } else { text.len() };
    write!(stream, "HTTP/1.1 {head}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{text}").ok()?;
    if cut {
        stream.flush().ok()?;
        std::thread::sleep(Duration::from_millis(1500));
        return None;
    }
    stream.conn.send_close_notify();
    stream.flush().ok()
}

/// From now on pages and files with this delegate take the stand-in's certificate.
pub fn trust(delegate: &AnyClass) {
    extern "C-unwind" fn take(_: &AnyObject, _: Sel, _: *mut AnyObject, challenge: &AnyObject, done: &DynBlock<dyn Fn(NSInteger, *mut AnyObject)>) {
        // SAFETY: documented calls. 0 is NSURLSessionAuthChallengeUseCredential.
        unsafe {
            let space: *mut AnyObject = msg_send![challenge, protectionSpace];
            let server: *mut AnyObject = msg_send![space, serverTrust];
            let credential: *mut AnyObject = msg_send![class!(NSURLCredential), credentialForTrust: server];
            done.call((0, credential));
        }
    }
    // SAFETY: the function has the signature of both methods.
    unsafe {
        let take = std::mem::transmute::<*const (), Imp>(take as *const ());
        for method in [sel!(webView:didReceiveAuthenticationChallenge:completionHandler:), sel!(download:didReceiveAuthenticationChallenge:completionHandler:)] {
            assert!(ffi::class_addMethod(std::ptr::from_ref(delegate).cast_mut(), method, take, c"v@:@@@?".as_ptr()).as_bool());
        }
    }
}
