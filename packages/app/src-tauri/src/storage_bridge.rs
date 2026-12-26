//! macOS only. Keep the host directory stable across the bundle-id change.
//! The only writer is the old identity. No WKWebsiteDataStore files are opened.
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    rand::{SecureRandom, SystemRandom},
};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, State, WebviewWindow};

const ORIGINAL: &str = "dev.book.open";
const SNAPSHOT: &str = "web-settings-v1.bin";
const KEY: &str = "web-settings.v1";
const UNREADABLE: &str = "Cannot open the saved OpenBook settings";

pub struct Bridge {
    pub root: PathBuf,
    _owner: File,
    key: Mutex<Option<LessSafeKey>>,
}

impl Bridge {
    fn acquire(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        // Keep the inode even on clean exit. The kernel releases the exclusive
        // lock on process death. Rust opens files close-on-exec (no sidecar leak).
        let owner = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(root.join("openbook-host.lock"))?;
        owner.try_lock().map_err(io::Error::from)?;
        Ok(Self {
            root,
            _owner: owner,
            key: Mutex::new(None),
        })
    }

    fn with_key<T>(
        &self,
        create: bool,
        run: impl FnOnce(&LessSafeKey) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.key.lock().map_err(|_| UNREADABLE)?;
        if slot.is_none() {
            let encoded = match super::keychain_get(KEY.into())? {
                Some(value) => value,
                // Never replace an inaccessible key or strand an existing snapshot.
                None => {
                    if !create
                        || self
                            .root
                            .join(SNAPSHOT)
                            .try_exists()
                            .map_err(|_| UNREADABLE)?
                    {
                        return Err(UNREADABLE.into());
                    }
                    let mut bytes = [0; 32];
                    SystemRandom::new()
                        .fill(&mut bytes)
                        .map_err(|_| UNREADABLE)?;
                    let value = STANDARD.encode(bytes);
                    super::keychain_set(KEY.into(), value.clone())?;
                    value
                }
            };
            let bytes = STANDARD.decode(encoded).map_err(|_| UNREADABLE)?;
            let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| UNREADABLE)?;
            *slot = Some(LessSafeKey::new(key));
        }
        run(slot.as_ref().ok_or(UNREADABLE)?)
    }
}

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let plugin = tauri::plugin::Builder::new("storage-bridge").setup(|app, _| {
        // Plugin setup precedes configured windows, unlike Builder::setup.
        let root = app.path().data_dir()?.join(ORIGINAL);
        let bridge = match Bridge::acquire(root) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                eprintln!("Another copy of OpenBook owns the data directory");
                std::process::exit(0);
            }
            result => result?,
        };
        app.manage(bridge);
        Ok(())
    });
    if cfg!(debug_assertions) {
        return plugin.build();
    }
    plugin
        .js_init_script("window.__OPENBOOK_MAC_BRIDGE__ = true;")
        .build()
}

// v1 = random 96-bit nonce || ciphertext || authentication tag. Bind the
// versioned filename as associated data. Even the temporary file is encrypted.
fn save(root: &Path, key: &LessSafeKey, settings: String) -> Result<(), String> {
    let mut nonce = [0; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| UNREADABLE)?;
    let mut bytes = settings.into_bytes();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(SNAPSHOT),
        &mut bytes,
    )
    .map_err(|_| UNREADABLE)?;
    let temp = root.join(format!(".{SNAPSHOT}.{}", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|e| e.to_string())?;
    let result = (|| -> io::Result<()> {
        file.write_all(&nonce)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, root.join(SNAPSHOT))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(|e| e.to_string())
}

fn load(root: &Path, key: &LessSafeKey) -> Result<String, String> {
    let mut bytes = fs::read(root.join(SNAPSHOT)).map_err(|_| UNREADABLE)?;
    let (nonce, body) = bytes.split_at_mut_checked(NONCE_LEN).ok_or(UNREADABLE)?;
    let plaintext = key
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).map_err(|_| UNREADABLE)?,
            Aad::from(SNAPSHOT),
            body,
        )
        .map_err(|_| UNREADABLE)?;
    String::from_utf8(plaintext.to_vec()).map_err(|_| UNREADABLE.into())
}

#[tauri::command]
pub async fn save_web_settings(
    window: WebviewWindow,
    state: State<'_, Bridge>,
    settings: String,
) -> Result<(), String> {
    if cfg!(debug_assertions) || window.label() != "main" || window.config().identifier != ORIGINAL
    {
        return Err("Not the settings exporter".into());
    }
    state.with_key(true, |key| save(&state.root, key, settings))
}

// Reserved for step 2's same-origin bootstrap window, before opening index.html.
#[tauri::command]
pub async fn load_web_settings(
    window: WebviewWindow,
    state: State<'_, Bridge>,
) -> Result<String, String> {
    if cfg!(debug_assertions)
        || window.label() != "settings-import"
        || window.config().identifier != "pub.book.open"
    {
        return Err("Not the settings importer".into());
    }
    state.with_key(false, |key| load(&state.root, key))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    #[test]
    fn force_quit_releases_lock_but_a_parented_server_is_never_reaped() {
        const CHILD: &str = "OPENBOOK_TEST_BRIDGE_CHILD";
        if let Some(root) = std::env::var_os(CHILD) {
            let owner = Bridge::acquire(root.into()).unwrap();
            fs::write(owner.root.join("ready"), "").unwrap();
            std::thread::sleep(std::time::Duration::from_secs(10));
            return;
        }
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        // Run only this test in a disposable child with the sidecar basename.
        let exe = root.join("openbook-server-test");
        fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let mut child = std::process::Command::new(exe)
            .arg("force_quit_releases_lock")
            .env(CHILD, &root)
            .spawn()
            .unwrap();
        let pid = child.id() as i32;
        for _ in 0..200 {
            if root.join("ready").exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(root.join("ready").exists());
        assert!(Bridge::acquire(root.clone()).is_err());
        fs::write(root.join("server.json"), format!(r#"{{"pid":{pid}}}"#)).unwrap();
        let result = crate::reap_orphan_sidecar(root.to_str().unwrap());
        let alive = child.try_wait().unwrap().is_none();
        if alive {
            child.kill().unwrap();
        }
        child.wait().unwrap();
        Bridge::acquire(root.clone()).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert!(result.is_err() && alive);
    }

    #[test]
    fn private_authenticated_roundtrip() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[7; 32]).unwrap());
        let path = root.join(SNAPSHOT);
        save(&root, &key, "first".into()).unwrap();
        let old = File::open(&path).unwrap();
        save(&root, &key, "secret".into()).unwrap();
        assert_ne!(
            old.metadata().unwrap().ino(),
            path.metadata().unwrap().ino()
        );
        assert_eq!(load(&root, &key).unwrap(), "secret");
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        let mut bytes = fs::read(&path).unwrap();
        assert!(!bytes.windows(6).any(|s| s == b"secret"));
        bytes[0] ^= 1;
        fs::write(path, bytes).unwrap();
        assert!(load(&root, &key).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
