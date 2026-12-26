# OpenBook 3.32.0 · desktop maintenance release

**Prepare only until the owner authorizes publication.** Never merge this branch
into main. Only the desktop package changes version. No Nx, npm, production
branch push, GitHub Latest change or shared release lock.

## Before approval

1. Deploy the account service's major-upgrade support first. Using the 3.32.0 version parameter,
   verify the normal check offers 4, the ordinary manifest
   returns 204 and an explicit request returns a stable 4.x with a signature.
   Check all four targets. For example, on Apple silicon run

   ```sh
   api=https://account.book.pub/api/updates
   manifest="$api/manifest?target=darwin&arch=aarch64&current_version=3.32.0"
   curl -fsS "$api/check?version=3.32.0&target=darwin&arch=aarch64" | jq
   curl -sS -o /dev/null -w '%{http_code}\n' "$manifest"
   curl -fsS -H 'X-OpenBook-Upgrade-Major: 4' "$manifest" | jq '{version,url,signed:(.signature|length>0)}'
   ```

2. Review the diff and run the read-only plan. Confirm that the pinned key,
   endpoint and `dev.book.open` ID match 3.31.0. The same ID carries local data
   into 4.x. Use Settings → Backup & restore → Export backup first. Server migrations 0031–0034 change trash lineage
   and page revision tracking. Never promise a downgrade. On macOS the service
   must route upgrades through a working old-ID bridge before offering a
   renamed build, including explicit jumps from 3.32.

   ```sh
   git switch bb/release-3.32
   git diff --stat v3.31.0...HEAD
   node scripts/plan-desktop-332.mjs
   gh release view --json tagName
   ```

## Owner-authorized commands only

Both environments allow `main` and `v*` tags. Use a lightweight, non-version
dispatch tag on the approved SHA. It has no release and is outside main history.

```sh
set -eu
sha=$(git rev-parse HEAD)
ref=v-bridge-332-$sha
git push origin HEAD:refs/heads/bb/release-3.32
git push origin "$sha:refs/tags/$ref"
gh workflow run release.yml --ref "$ref"
gh run list --workflow release.yml --commit "$sha" --limit 3
```

In Actions, match the run's SHA and review **Release v3.32.0 (on approval)**
in the **release** environment. Reject stale runs. Approval authorizes signing
in **publish** and publication after every build passes. The workflow checks
all five updater signatures, creates a fresh tag, uploads 14 files to a draft,
then publishes with [make_latest=false](https://docs.github.com/en/rest/releases/releases#update-a-release).

## Verify or withdraw

```sh
gh release view v3.32.0 --json isDraft,isPrerelease,assets --jq '[.isDraft,.isPrerelease,(.assets|length)]'
gh release view --json tagName
git ls-remote origin refs/tags/v3.32.0
```

Expect `[false,false,14]`, Latest still on 4.x and the reviewed SHA. After the
run finishes, you can delete the temporary dispatch tag with
`git push origin --delete "refs/tags/v-bridge-332-$sha"`. Keep `v3.32.0`.

Confirm the normal manifest offers 3.32.0 on all four targets. Use 3.30.0
on Windows because 3.31.0 had no Windows build.

```sh
api=https://account.book.pub/api/updates
curl -fsS "$api/manifest?target=darwin&arch=aarch64&current_version=3.31.0" | jq .version
curl -fsS "$api/manifest?target=darwin&arch=x86_64&current_version=3.31.0" | jq .version
curl -fsS "$api/manifest?target=linux&arch=x86_64&current_version=3.31.0" | jq .version
curl -fsS "$api/manifest?target=windows&arch=x86_64&current_version=3.30.0" | jq .version
```

Repeat the 3.32 checks above. Most people will see the major upgrade notice
once after 3.32 installs. Anyone who misses it can use Settings → Updates.
Exercise the button and restart choice with disposable data. Windows may
exit during installation. Security-only and checks-off users need a manual
check for this non-security update. 2.x needs a manual installer.

**Withdrawal requires owner approval.** If only a draft or tag exists after
failure, stop for inspection. Tags are public even when a draft is private.
For a published release, archive the evidence, then run
`gh release delete v3.32.0 --yes`. Keep the version tag. The account service
revalidates GitHub releases every 900 seconds and has no denylist or cache
purge command. Offers should stop within about 15 minutes. Verify that
unauthenticated downloads are unavailable and this request returns HTTP 204.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' 'https://account.book.pub/api/updates/manifest?target=darwin&arch=aarch64&current_version=3.31.0'
```

Never replace signed assets or reuse the version. A staged or installed copy
needs a forward fix.
