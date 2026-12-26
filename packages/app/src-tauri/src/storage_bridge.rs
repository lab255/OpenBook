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
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Listener, Manager, State, WebviewWindow};

const ORIGINAL: &str = "dev.book.open";
const SNAPSHOT: &str = "web-settings-v1.bin";
const KEY: &str = "web-settings.v1";
const UNREADABLE: &str = "Cannot open the saved OpenBook settings";

pub struct Bridge {
    pub root: PathBuf,
    _owner: Option<File>,
    key: Mutex<Option<LessSafeKey>>,
    last_status: Mutex<Option<Instant>>,
}

impl Bridge {
    fn acquire(root: &Path) -> io::Result<File> {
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
        // A relaunch can start while the old host still owns its descriptor.
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match owner.try_lock() {
                Ok(()) => return Ok(owner),
                Err(std::fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(e.into()),
            }
        }
    }

    // Run the entire launch decision before Tauri creates any windows. A busy
    // owner is a normal exit, never an error propagated to Builder::expect.
    fn launch(root: PathBuf, managed: bool, warn: impl FnOnce(&str)) -> Option<Self> {
        let owner = match Self::acquire(&root) {
            Ok(file) => Some(file),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                warn("Quit the other copy of OpenBook before opening this one");
                return None;
            }
            Err(e) => {
                eprintln!("[settings] host lock unavailable ({e}), continuing with single-instance and database locks");
                None
            }
        };
        if managed {
            if let Err(message) = super::reap_orphan_sidecar(&root.to_string_lossy()) {
                warn(message);
                return None;
            }
            // Only clean up under exclusive ownership. Never race a live writer.
            if owner.is_some() {
                cleanup_temps(&root);
            }
        }
        Some(Self {
            root,
            _owner: owner,
            key: Mutex::new(None),
            last_status: Mutex::new(None),
        })
    }

    // The status check deliberately reopens Keychain. Limit the actual read
    // in the host, including failures and callers arriving during a prompt.
    // Never reuse a successful result for a later snapshot.
    fn check_status(
        &self,
        expected: Option<&str>,
        read_key: impl FnOnce() -> Result<String, String>,
    ) -> Result<SettingsStatus, String> {
        const BUSY: &str = "Settings check unavailable. Try again in a minute.";
        let mut last = match self.last_status.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::WouldBlock) => return Err(BUSY.into()),
            Err(std::sync::TryLockError::Poisoned(error)) => {
                // A panicking Keychain call left only a timestamp behind.
                self.last_status.clear_poison();
                error.into_inner()
            }
        };
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
            return Err(BUSY.into());
        }
        *last = Some(Instant::now()); // Keep the cooldown even if Keychain unwinds.
        let encoded = read_key();
        *last = Some(Instant::now());
        let bytes = STANDARD.decode(encoded?).map_err(|_| UNREADABLE)?;
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| UNREADABLE)?);
        Ok(snapshot_status(&self.root, &key, expected))
    }

    fn with_key<T>(
        &self,
        create: bool,
        run: impl FnOnce(&LessSafeKey) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.key.lock().unwrap_or_else(|error| {
            // Re-read the persisted key after a panic. Never replace an existing snapshot.
            let mut slot = error.into_inner();
            *slot = None;
            self.key.clear_poison();
            slot
        });
        if slot.is_none() {
            let encoded = match super::read_keychain(KEY.into())? {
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
                    super::write_keychain(KEY.into(), value.clone())?;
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
        let Some(bridge) = Bridge::launch(root, !cfg!(debug_assertions), |message| {
            rfd::MessageDialog::new()
                .set_title("OpenBook")
                .set_description(message)
                .show();
        }) else {
            std::process::exit(0);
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlushResult {
    Saved,
    Unchanged,
    Failed,
}

// The webview remains alive during the normal sidecar drain. Wait off the
// event loop, bounded even if the page failed to load or Keychain is locked.
pub fn request_flush(app: &AppHandle) -> Option<std::sync::mpsc::Receiver<FlushResult>> {
    if cfg!(debug_assertions) || app.config().identifier != ORIGINAL {
        return None;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.once("web-settings-flushed", move |event| {
        let result = serde_json::from_str(event.payload()).unwrap_or(FlushResult::Failed);
        let _ = tx.send(result);
    });
    app.emit_to("main", "flush-web-settings", ()).ok()?;
    Some(rx)
}

fn cleanup_temps(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let prefix = format!(".{SNAPSHOT}.");
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|s| s.strip_prefix(&prefix)) else {
            continue;
        };
        if suffix.len() == 36
            && uuid::Uuid::parse_str(suffix).is_ok()
            && entry.file_type().is_ok_and(|kind| kind.is_file())
        {
            let _ = fs::remove_file(entry.path());
        }
    }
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

fn load(root: &Path, key: &LessSafeKey) -> Result<(String, u64), String> {
    use std::io::Read;
    let mut file = File::open(root.join(SNAPSHOT)).map_err(|_| UNREADABLE)?;
    let saved = file
        .metadata()
        .and_then(|m| m.modified())
        .map_err(|_| UNREADABLE)?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| UNREADABLE)?
        .as_millis() as u64;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| UNREADABLE)?;
    let (nonce, body) = bytes.split_at_mut_checked(NONCE_LEN).ok_or(UNREADABLE)?;
    let plaintext = key
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).map_err(|_| UNREADABLE)?,
            Aad::from(SNAPSHOT),
            body,
        )
        .map_err(|_| UNREADABLE)?;
    Ok((
        String::from_utf8(plaintext.to_vec()).map_err(|_| UNREADABLE)?,
        saved,
    ))
}

#[tauri::command]
pub fn focus_update_window(app: AppHandle) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or("Main window unavailable")?;
    main.unminimize().map_err(|e| e.to_string())?;
    main.show().map_err(|e| e.to_string())?;
    main.set_focus().map_err(|e| e.to_string())?;
    main.emit_to("main", "update-in-main", ())
        .map_err(|e| e.to_string())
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

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsStatus {
    last_saved_at_ms: Option<u64>,
    decryptable: bool,
}

fn snapshot_status(root: &Path, key: &LessSafeKey, expected: Option<&str>) -> SettingsStatus {
    // Report the mtime only for the exact file we authenticated, even if a
    // concurrent save replaced its directory entry while we were reading.
    let last_saved_at_ms = load(root, key)
        .ok()
        .filter(|(text, _)| expected.is_none_or(|required| required == text))
        .map(|(_, saved)| saved);
    SettingsStatus {
        last_saved_at_ms,
        decryptable: last_saved_at_ms.is_some(),
    }
}

// Check the persisted Keychain entry, not the writer's in-memory key. Do not
// return settings. Missing/denied access or failed authentication blocks readiness.
#[tauri::command]
pub async fn web_settings_status(
    expected: Option<String>,
    window: WebviewWindow,
    state: State<'_, Bridge>,
) -> Result<SettingsStatus, String> {
    if cfg!(debug_assertions) || window.label() != "main" || window.config().identifier != ORIGINAL
    {
        return Err("Not the settings exporter".into());
    }
    state.check_status(expected.as_deref(), || {
        super::read_keychain(KEY.into())?.ok_or_else(|| UNREADABLE.into())
    })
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
    state.with_key(false, |key| load(&state.root, key).map(|(text, _)| text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    #[test]
    fn launch_survives_lock_errors_and_waits_for_a_relaunch() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let launch = || Bridge::launch(root.clone(), true, |msg| panic!("{msg}")).unwrap();
        let lock = root.join("openbook-host.lock");
        symlink("other", &lock).unwrap();
        assert!(launch()._owner.is_none());
        assert!(!root.join("other").exists());
        fs::remove_file(&lock).unwrap();
        fs::write(&lock, "").unwrap();
        fs::set_permissions(&lock, fs::Permissions::from_mode(0o400)).unwrap();
        assert!(launch()._owner.is_none());
        fs::remove_file(&lock).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o500)).unwrap();
        let unlocked = launch();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(unlocked._owner.is_none());
        let first = launch();
        let orphan = root.join(format!(".{SNAPSHOT}.{}", uuid::Uuid::new_v4()));
        let keep = root.join(format!(".{SNAPSHOT}.keep"));
        fs::write(&orphan, "").unwrap();
        fs::write(&keep, "").unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(first);
        });
        let next = launch();
        release.join().unwrap();
        assert!(next._owner.is_some());
        assert!(!orphan.exists() && keep.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn force_quit_releases_lock_but_a_parented_server_is_never_reaped() {
        const CHILD: &str = "OPENBOOK_TEST_BRIDGE_CHILD";
        if let Some(root) = std::env::var_os(CHILD) {
            let _owner = Bridge::acquire(Path::new(&root)).unwrap();
            fs::write(Path::new(&root).join("ready"), "").unwrap();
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
        let lock = File::open(root.join("openbook-host.lock")).unwrap();
        assert!(matches!(
            lock.try_lock(),
            Err(std::fs::TryLockError::WouldBlock)
        ));
        // Simulate a pre-bridge child that never took the new lock.
        fs::rename(root.join("openbook-host.lock"), root.join("child.lock")).unwrap();
        fs::write(root.join("server.json"), format!(r#"{{"pid":{pid}}}"#)).unwrap();
        let mut warning = String::new();
        let result = Bridge::launch(root.clone(), true, |msg| warning.push_str(msg));
        let alive = child.try_wait().unwrap().is_none();
        if alive {
            child.kill().unwrap();
        }
        child.wait().unwrap();
        lock.try_lock().unwrap();
        fs::remove_dir_all(root).unwrap();
        assert!(result.is_none() && alive);
        assert!(warning.contains("Quit the other copy"));
    }

    #[test]
    fn updater_accepts_marked_dynamic_and_static_manifests() {
        // tauri-plugin-updater 2.10.1 clones this JSON into raw_json before
        // deserializing the same response as RemoteRelease (updater.rs).
        let response = serde_json::json!({
            "version": "5.0.0", "url": "https://example.org/OpenBook.app.tar.gz",
            "signature": "fixture", "openbookMacBundleId": "pub.book.open"
        });
        let platforms = serde_json::json!({
            "version": "5.0.0", "openbookMacBundleId": "pub.book.open",
            "platforms": {"darwin-aarch64": {
                "url": "https://example.org/OpenBook.app.tar.gz", "signature": "fixture"
            }}
        });
        for manifest in [response, platforms] {
            let release: tauri_plugin_updater::RemoteRelease =
                serde_json::from_value(manifest).unwrap();
            assert_eq!(release.version.to_string(), "5.0.0");
        }
    }

    #[test]
    fn status_limits_simultaneous_checks_and_denials_without_reusing_success() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let bridge = Bridge::launch(root.clone(), false, |_| unreachable!()).unwrap();
        let unexpected = || panic!("repeated Keychain prompt");
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = bridge.check_status(None, || panic!("Keychain interrupted"));
        }));
        assert!(panic.is_err());
        assert!(bridge.check_status(None, unexpected).is_err());
        assert!(!bridge.last_status.is_poisoned());
        *bridge.last_status.lock().unwrap() = None;

        let denied = bridge.check_status(None, || {
            assert!(bridge.check_status(None, unexpected).is_err());
            Err("denied".into())
        });
        assert!(denied.is_err());
        assert!(bridge.check_status(None, unexpected).is_err());

        let expire = || {
            *bridge.last_status.lock().unwrap() =
                Instant::now().checked_sub(Duration::from_secs(61));
        };
        expire();
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[7; 32]).unwrap());
        let read = || Ok(STANDARD.encode([7; 32]));
        save(&root, &key, "first".into()).unwrap();
        assert!(bridge.check_status(None, read).unwrap().decryptable);
        fs::remove_file(root.join(SNAPSHOT)).unwrap();
        assert!(bridge.check_status(None, unexpected).is_err());
        expire();
        assert!(!bridge.check_status(None, read).unwrap().decryptable);
        fs::remove_dir_all(root).unwrap();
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
        assert_eq!(load(&root, &key).unwrap().0, "secret");
        let status = snapshot_status(&root, &key, Some("secret"));
        assert!(status.decryptable && status.last_saved_at_ms.unwrap() > 0);
        assert!(!snapshot_status(&root, &key, Some("different")).decryptable);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        let mut bytes = fs::read(&path).unwrap();
        assert!(!bytes.windows(6).any(|s| s == b"secret"));
        bytes[0] ^= 1;
        fs::write(path, bytes).unwrap();
        assert!(load(&root, &key).is_err());
        let status = snapshot_status(&root, &key, Some("secret"));
        assert!(!status.decryptable && status.last_saved_at_ms.is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
