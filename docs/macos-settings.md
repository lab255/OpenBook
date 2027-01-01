# macOS settings handoff

This release still uses `dev.book.open`. It prepares a one-way handoff for a
future macOS bundle ID. The database, host config, socket and mirror stay put.
No migration reads or copies private WebKit files. Windows and Linux do not
participate.

The release host writes `~/Library/Application Support/dev.book.open/web-settings-v1.bin`.
Only the main window exports, on startup and after successful localStorage
mutations. Storage events cover other windows. Changes are batched at 1.5 s
intervals. Blur and ordinary quit flush pending changes immediately. Shutdown
waits up to 1.5 s for the acknowledgement alongside the server drain.
The main window answers `flush-web-settings` with `web-settings-flushed`.
Its payload is `saved` after an atomic write, `unchanged` when no write was
needed, or `failed` on error or during the one-minute failure cooldown.
Requesting `{"force":true}` writes even unchanged values. Only `saved`
confirms a fresh write. A quit acknowledgement alone cannot authorize an upgrade.
The last completed snapshot survives an interrupted write. Reopen
this version to refresh after a crash or a Keychain or disk error.

The native host encrypts the entire JSON payload with AES-256-GCM using a
random key in service `pub.book.openbook`, entry `web-settings.v1`. The v1 file
contains a fresh 12-byte random nonce, ciphertext and authentication tag. The
filename is authenticated. The host syncs a new mode-0600 file in the same
directory before renaming it over the previous snapshot. No plaintext fallback
or replacement key for an existing snapshot. The snapshot alone is not a
portable backup.

The generic Keychain commands reserve `web-settings.*` for native use.
The main window can call `web_settings_status` to re-read the key and verify
the snapshot. It returns `decryptable` and `lastSavedAtMs` (file modification
time in Unix milliseconds for the authenticated file, otherwise null).
The native host rejects overlapping checks and allows one Keychain read
per minute, including denied attempts. It never returns a cached success.
Treat rejection or failed decryption as unavailable. The time is a freshness
hint. An updater must still await a successful save before installing a build
with the new identity. A restart can bypass ordinary quit handling.

## Storage inventory

The allowlist lives in `packages/app/src/data/storageBridge.ts`. A trailing
`*` denotes a variable suffix. All carried values, even UI state, are encrypted.

| Treatment | Keys |
| --- | --- |
| Carry over | `theme`, `hud`, `openbook.theme`, `openbook.appearance`, `openbook.locale`, `openbook.preferences` |
| Carry over | `openbook.currentPageId`, `openbook.recents`, `openbook.favorites`, `openbook.iconRecents`, `openbook.onboarding.publishNudge`, `openbook.home.widgets`, `openbook.sidebar.sections` |
| Carry over until adopted by page properties | `openbook.icon.*`, `openbook.pagetheme.*`, `openbook.cover.*`, `openbook.pagefont.*`, `openbook.fullwidth.*` |
| Carry over | `ob.board.lanes.*`, `ob.timeline.bands.*`, `ob.timeline.scale.*`, `openbook.groupsync.*` |
| Carry over | `openbook.deviceId`, `openbook.accounts.active`, `openbook.guestName`, `openbook.forwarding.enabled`, `openbook.forwarding.audience`, `openbook.forwarding.keepAwake` |
| Carry over | `openbook.trustedRegistries`, `openbook.storeRevocations`, `openbook.storePluginProvenance`, `openbook.bundledPluginsDismissed` |
| Carry over | `updates.cadence`, `updates.securityOnly`, `updates.advisorySnooze`, `updates.dismissedAdvisoryIds`, `updates.lastSeenAdvisory`, `updates.majorAnnounced`, `updates.latestMajorSeen` |
| Secret or potentially credential-bearing, carry over encrypted | `openbook.libraries`, `openbook.libraries.device`, `openbook.workspaces`, `openbook.serverUrl`, `openbook.accountUrl`, `openbook.accounts`, `openbook.signInServers`, `openbook.forwarding.pendingUnbind:*`, `openbook.pluginStores`, `openbook.plugin.*` |
| Can be rebuilt, omit | `ob.geocode.cache.v1`, `updates.lastCheckAt`, `updates.lastCheckSuccessAt` |
| Secret, omit | `openbook.serverTokens`, legacy `openbook.serverToken`, legacy `openbook.account`, `openbook.account.handoff`, `openbook.account.token.*`, `openbook.dev.forwarding.site-identity` and its `.*` suffixes |
| Can be rebuilt, destination only | `openbook.settingsImported.v1` (completion marker) |
| Outside localStorage, omit | `openbook.account.pending` (sign-in state), `openbook.crashedPageIds` (session recovery) |

Unknown keys are excluded. A token-protected remote server requires its token
again. Complete in-flight sign-ins again. A legacy single account that never
finished moving its token into Keychain needs a fresh sign-in. Normal signed
builds already use Keychain for `account.token.<id>` and
`forwarding.site-identity[.<id>]`. Grant access to the signed replacement
when prompted. If denied, retry access before provisioning another identity.
Dev-only identities are excluded.

## Update manifest

On macOS, route older clients through a signed release containing this gate
under `dev.book.open` first. This includes clients crossing a major version.
Only for the update that replaces that bundle with `pub.book.open`, send
`"openbookMacBundleId": "pub.book.open"` at the **top level** of the pinned
Tauri manifest, alongside `version` in both formats (outside `platforms`
for a static manifest). The account check response cannot set
this flag. Omitted and unknown values leave installation unchanged. Windows
and Linux ignore the flag. Stop sending it after the transition.

The updater signature covers the downloaded package only. The manifest
flag is unsigned. Removing it skips the settings check while package
verification still applies. On an existing installation the renamed app
must offer recovery for missing or stale settings before opening the editor.

On release Macs only the main window schedules checks because all windows
share the last-check time. Manual checks still work everywhere. A secondary
window receiving the mark brings the main window forward before downloading
anything. Continue in Settings → Updates there.

Tauri updater 2.10.1 preserves the original JSON before parsing RemoteRelease
and exposes it as `Update.rawJson`. After download (and the Restart choice
for a major upgrade), the main window forces a fresh write and requires
`saved`. It passes the current snapshot as `expected` to `web_settings_status`.
The host authenticates and compares the decrypted contents. The window
checks for intervening changes before calling install. If any step fails,
the update stays uninstalled. Check disk space and Keychain access, then
retry from the main window after a minute.

## Receiving side

The importer is dormant under the current ID. Only the future
`pub.book.open` bootstrap window named `settings-import` can request the
authenticated snapshot. It must await `importSettingsOnce(localStorage)` on
the same origin before creating the main window. The importer validates the
whole payload before writing, fills missing keys only and writes its completion
marker last. It never binds a pre-existing server token to an imported URL.
Failures leave the marker unset for retry. Once complete, deleting a setting
does not bring it back on subsequent launches.
