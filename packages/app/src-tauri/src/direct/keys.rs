//! This app's own key pair, and the place where it and the connections are kept.
//!
//! The key is made once and stays in the system's key store. Without a key store there is no
//! key and so no connection. The page can't ask for anything in here: its own commands use
//! another service name.

use std::sync::Arc;

use rustls::crypto::ring::{default_provider, sign::any_eddsa_type};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use rustls::sign::CertifiedKey;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use tokio::task::spawn_blocking;

use super::Fault;

const KEY: &str = "key";
/// The last `list` value of the library's table of devices. See [`super::door`].
pub const LIST: &str = "list";
/// See [`Unconfirmed`].
pub const UNCONFIRMED: &str = "unconfirmed";
/// See [`Connection`].
pub const LIBRARIES: &str = "libraries";

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex<const N: usize>(text: &str) -> Option<[u8; N]> {
    let mut out = [0; N];
    if text.len() != 2 * N || !text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    for (byte, pair) in out.iter_mut().zip(text.as_bytes().chunks(2)) {
        *byte = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(out)
}

pub fn random<const N: usize>() -> Option<[u8; N]> {
    let mut out = [0; N];
    default_provider().secure_random.fill(&mut out).ok()?;
    Some(out)
}

/// Which computer it is: the SHA-256 of its public key. Name, address and port say nothing.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Fingerprint(String);

impl Fingerprint {
    pub fn of(public_key: &[u8]) -> Self {
        Self(hex(&Sha256::digest(public_key)))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for Fingerprint {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        unhex::<32>(&text).ok_or("not a fingerprint")?;
        Ok(Self(text))
    }
}

/// Where keys are kept. Tests use one in memory.
pub trait KeyStore: Send + Sync {
    /// `Ok(None)` only when there is certainly nothing under that name.
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
}

pub struct SystemStore;

/// Not the service of the `keychain_*` commands, which the page can call.
const SERVICE: &str = "pub.book.openbook.direct";

impl KeyStore for SystemStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match keyring::Entry::new(SERVICE, name).and_then(|entry| entry.get_password()) {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, name)
            .and_then(|entry| entry.set_password(value))
            .map_err(|error| error.to_string())
    }
}

/// This app's key pair. It is the same for opening libraries and for letting others in.
#[derive(Clone)]
pub struct Identity {
    pub certified: Arc<CertifiedKey>,
    pub fingerprint: Fingerprint,
}

/// An Ed25519 private key in PKCS#8 is these bytes and then the 32 secret ones (RFC 8410).
const PKCS8_ED25519: [u8; 16] = [0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20];

impl Identity {
    fn from_secret(secret: &[u8; 32]) -> Option<Self> {
        let pkcs8 = [&PKCS8_ED25519[..], secret].concat();
        let key = any_eddsa_type(&PrivatePkcs8KeyDer::from(pkcs8)).ok()?;
        let public = key.public_key()?.as_ref().to_vec();
        Some(Self {
            fingerprint: Fingerprint::of(&public),
            certified: Arc::new(CertifiedKey::new(vec![CertificateDer::from(public)], key)),
        })
    }

    /// The stored key, or a new one if there is none yet. A store that can't be read or
    /// written, and a key that can't be understood, mean no key: never another one.
    pub fn load_or_make(store: &dyn KeyStore) -> Result<Self, Fault> {
        let secret = match store.get(KEY).map_err(|_| Fault::NoKeyStore)? {
            Some(stored) => unhex(&stored).ok_or(Fault::NoKeyStore)?,
            None => {
                let secret = random::<32>().ok_or(Fault::NoKeyStore)?;
                store.set(KEY, &hex(&secret)).map_err(|_| Fault::NoKeyStore)?;
                if store.get(KEY).ok().flatten().as_deref() != Some(&hex(&secret)) {
                    return Err(Fault::NoKeyStore);
                }
                secret
            }
        };
        Self::from_secret(&secret).ok_or(Fault::NoKeyStore)
    }
}

/// A library on another computer that this app may open.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    /// What the page calls it by.
    pub id: String,
    pub fingerprint: Fingerprint,
    pub computer: String,
    pub library: String,
    /// Where it was last found. Always on this computer, see [`super::HERE`].
    pub port: u16,
}

/// A computer that is being let in. It is kept here from before the library adds it until both
/// persons agreed, and until then it can't connect. So whatever goes wrong in between, also
/// the app itself, the door knows at its next start which one to take out again.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Unconfirmed {
    pub fingerprint: Fingerprint,
    /// What the library had under this key before, which isn't the one to take out.
    pub before: Option<String>,
}

/// One value in the key store. It is read once and then kept in memory. The store can take
/// its time, or ask the person, so it is never waited for on a thread that serves others.
/// Changes are made one after the other, and a change that was begun is always finished.
pub struct Shelf<T> {
    store: Arc<dyn KeyStore>,
    name: &'static str,
    held: Arc<Mutex<Option<T>>>,
}

impl<T: Clone + Default + PartialEq + Serialize + DeserializeOwned + Send + 'static> Shelf<T> {
    pub fn new(store: Arc<dyn KeyStore>, name: &'static str) -> Self {
        Self { store, name, held: Arc::default() }
    }

    pub async fn read(&self) -> Result<T, Fault> {
        self.change(|value| value.clone()).await
    }

    /// The new value is in memory only once it is stored.
    pub async fn change<R: Send + 'static>(&self, change: impl FnOnce(&mut T) -> R) -> Result<R, Fault> {
        let mut held = self.held.clone().lock_owned().await;
        let (store, name) = (self.store.clone(), self.name);
        if held.is_none() {
            held = spawn_blocking(move || {
                *held = Some(match store.get(name).map_err(|_| Fault::NoKeyStore)? {
                    Some(stored) => serde_json::from_str(&stored).map_err(|_| Fault::NoKeyStore)?,
                    None => T::default(),
                });
                Ok(held)
            })
            .await
            .map_err(|_| Fault::NoKeyStore)??;
        }
        let mut next = held.clone().unwrap_or_default();
        let result = change(&mut next);
        if held.as_ref() != Some(&next) {
            let store = self.store.clone();
            spawn_blocking(move || {
                let json = serde_json::to_string(&next).map_err(|_| Fault::NoKeyStore)?;
                store.set(name, &json).map_err(|_| Fault::NoKeyStore)?;
                *held = Some(next);
                Ok(())
            })
            .await
            .map_err(|_| Fault::NoKeyStore)??;
        }
        Ok(result)
    }
}

/// The stand-in for tests, which never touch the login keychain.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore {
    pub values: std::sync::Mutex<std::collections::HashMap<String, String>>,
    pub broken: std::sync::atomic::AtomicBool,
    /// How long the next writing takes, in milliseconds. Zero once it has begun.
    pub slow: std::sync::atomic::AtomicU64,
}

#[cfg(test)]
impl KeyStore for MemoryStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        if self.broken.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("locked".into());
        }
        Ok(self.values.lock().unwrap().get(name).cloned())
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        if self.broken.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("locked".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(self.slow.swap(0, std::sync::atomic::Ordering::SeqCst)));
        self.values.lock().unwrap().insert(name.into(), value.into());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    #[test]
    fn the_key_is_made_once_and_kept() {
        let store = MemoryStore::default();
        let first = Identity::load_or_make(&store).unwrap();
        assert_eq!(first.fingerprint, Identity::load_or_make(&store).unwrap().fingerprint);
        assert_ne!(first.fingerprint, Identity::load_or_make(&MemoryStore::default()).unwrap().fingerprint);
    }

    #[test]
    fn without_a_key_store_there_is_no_key() {
        let store = MemoryStore::default();
        store.broken.store(true, Ordering::SeqCst);
        assert_eq!(Identity::load_or_make(&store).err(), Some(Fault::NoKeyStore));
        // A key that can't be understood is never replaced by another one.
        store.broken.store(false, Ordering::SeqCst);
        store.set(KEY, "not a key").unwrap();
        assert_eq!(Identity::load_or_make(&store).err(), Some(Fault::NoKeyStore));
        assert_eq!(store.get(KEY).unwrap().as_deref(), Some("not a key"));
    }

    #[test]
    fn a_fingerprint_has_one_form() {
        let good = Fingerprint::of(b"x");
        assert_eq!(Fingerprint::try_from(good.as_str().to_string()), Ok(good.clone()));
        for bad in [good.as_str().to_uppercase(), good.as_str()[1..].into(), format!("{}0", good.as_str()), String::new()] {
            assert!(Fingerprint::try_from(bad).is_err());
        }
    }
}
