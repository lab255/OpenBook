//! How the door proves its requests to the library.
//!
//! The secret is new at each start of the library and separate from the owner's. The library
//! gets it as the first line on its standard input, so it is in no file, argument or
//! environment. In here it can only be used to make marks: nothing hands it out again.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::keys::{hex, random, Fingerprint};

/// Says which connected computer a request is from (`X-OpenBook-Device`).
pub const DEVICE_HEADER: &str = "x-openbook-device";
/// On the door's own calls (`X-OpenBook-Door`).
pub const DOOR_HEADER: &str = "x-openbook-door";

pub fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

pub struct DoorKey([u8; 32]);

impl DoorKey {
    /// `None` when the system has no random numbers to give: then this start has no door.
    pub fn new() -> Option<Self> {
        random().map(Self)
    }

    fn proof(&self, lines: &[&str]) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.0).expect("HMAC takes any key length");
        mac.update(lines.join("\n").as_bytes());
        hex(&mac.finalize().into_bytes())
    }

    /// The mark on a request of `device`. `target` is the path and query as they are sent.
    pub fn device_mark(&self, device: &Fingerprint, now: u64, method: &str, target: &str) -> String {
        let (device, now) = (device.as_str(), now.to_string());
        let proof = self.proof(&["openbook-device-mark", "v1", device, &now, method, target]);
        format!("v1.{device}.{now}.{proof}")
    }

    /// The mark on a call of the door itself.
    pub fn door_mark(&self, now: u64, method: &str, target: &str, body: &[u8]) -> String {
        let (now, body) = (now.to_string(), hex(&Sha256::digest(body)));
        let proof = self.proof(&["openbook-door-call", "v1", &now, method, target, &body]);
        format!("v1.{now}.{proof}")
    }

    /// The line that hands the secret to the library.
    pub fn first_line(&self) -> String {
        format!("OPENBOOK_DOOR {{\"v\":1,\"secret\":\"{}\"}}\n", hex(&self.0))
    }
}

impl Drop for DoorKey {
    fn drop(&mut self) {
        self.0.fill(0);
        std::hint::black_box(&self.0);
    }
}

/// The key of the library that is running now, or `None` while there is none to talk to.
pub type CurrentKey = watch::Receiver<Option<Arc<DoorKey>>>;

/// Follows one library start after the other. Whoever watches gets a key once that library
/// has said it is ready, and loses it before that library is stopped.
pub struct KeyRelay {
    next: Option<Arc<DoorKey>>,
    current: watch::Sender<Option<Arc<DoorKey>>>,
}

impl Default for KeyRelay {
    fn default() -> Self {
        Self { next: None, current: watch::channel(None).0 }
    }
}

impl KeyRelay {
    pub fn watch(&self) -> CurrentKey {
        self.current.subscribe()
    }

    /// The library that was just started has been given this key.
    pub fn handed_over(&mut self, key: DoorKey) {
        self.next = Some(Arc::new(key));
    }

    /// That library is listening.
    pub fn ready(&mut self) {
        if let Some(key) = self.next.take() {
            self.current.send_replace(Some(key));
        }
    }

    pub fn gone(&mut self) {
        self.next = None;
        self.current.send_if_modified(|key| key.take().is_some());
    }
}

#[cfg(test)]
pub fn test_key() -> DoorKey {
    DoorKey(std::array::from_fn(|i| i as u8))
}

#[cfg(test)]
mod tests {
    use super::*;

    // The library's tests check the same values.
    #[test]
    fn the_marks_are_the_ones_the_library_expects() {
        let device = Fingerprint::of(b"openbook test device");
        assert_eq!(device.as_str(), "8a4c2b328607a89ae4540a52e8865a421b2f74ac83e7ff3c96055e757c4f17be");
        assert_eq!(
            test_key().device_mark(&device, 1_798_761_600, "GET", "/api/pages?limit=5"),
            "v1.8a4c2b328607a89ae4540a52e8865a421b2f74ac83e7ff3c96055e757c4f17be.1798761600.\
             cb52ef1b8b8ad31bde1b66549b35646c31b95bcce1f2a1fa63f0a0ef52642217",
        );
        assert_eq!(
            test_key().door_mark(1_798_761_600, "POST", "/api/devices", br#"{"state":"test"}"#),
            "v1.1798761600.747b3d8f756e4bc6ab95112bdc642ca69c4ad9cbee7816ba6df983945f45e058",
        );
    }

    #[test]
    fn the_first_line_is_short_and_ends() {
        let line = test_key().first_line();
        assert!(line.starts_with(r#"OPENBOOK_DOOR {"v":1,"secret":"000102"#) && line.ends_with("1e1f\"}\n"));
        assert!(line.len() <= 256);
    }

    #[test]
    fn each_start_has_a_key_of_its_own() {
        assert_ne!(DoorKey::new().unwrap().0, DoorKey::new().unwrap().0);
    }

    #[test]
    fn a_key_counts_from_the_ready_line_until_the_library_goes() {
        let mut relay = KeyRelay::default();
        let seen = relay.watch();
        relay.ready(); // nothing was handed over
        assert!(seen.borrow().is_none());
        relay.handed_over(test_key());
        assert!(seen.borrow().is_none());
        relay.ready();
        assert!(seen.borrow().is_some());
        relay.gone();
        assert!(seen.borrow().is_none());
        relay.handed_over(test_key());
        relay.gone(); // it stopped before it was ready
        relay.ready();
        assert!(seen.borrow().is_none());
    }
}
