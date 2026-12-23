import {
  assetsIslandScript, BOOK_RUNTIME_FILE, bookRuntimeScripts, libraryToBookFiles, readIsland,
  type BookFolderFile, type BookPageRecord, type ExportAssetEntry, type LibraryBackup,
} from '@book.dev/sdk';
import {collectExportAssetIds} from './exportAssets';
import {artifactPageCsp, artifactPolicy, artifactViewer, type ArtifactPolicy} from './artifactPolicy';
import {inlineScriptHash} from './exportCsp';

/** A folder keeps one shared viewer. Only artifact pages need the asset island
 * and its guarded boot. The SDK's lossless sidecar remains the original backup. */
export function exportBookFiles(snapshot: LibraryBackup, runtime?: string): BookFolderFile[] {
  const files = libraryToBookFiles(snapshot, {runtime});
  if (!runtime || !snapshot.assets?.length) return files;
  const assets = new Map(snapshot.assets.map(a => [a.id, a]));
  const policies: ArtifactPolicy[] = [];
  for (const file of files) {
    if (!file.path.endsWith('.html')) continue;
    const page = readIsland<BookPageRecord>(file.contents);
    if (!page) continue;
    const entries: Record<string, ExportAssetEntry> = Object.create(null);
    for (const id of collectExportAssetIds(page.data).artifacts) {
      const asset = assets.get(id);
      if (!asset) continue;
      const bytes = Uint8Array.from(atob(asset.bytesBase64), c => c.charCodeAt(0));
      entries[id] = {mime: 'text/html', encoding: 'utf8', data: new TextDecoder().decode(bytes)};
    }
    if (!Object.keys(entries).length) continue;
    const island = assetsIslandScript(entries);
    const plan = artifactPolicy(island)!;
    policies.push(plan);
    const boot = `
document.addEventListener('DOMContentLoaded', async function () {
  if (!window.OpenBookViewer || window.__OB_NO_HYDRATE) return;
  const source = JSON.parse(document.querySelector('script[data-openbook-snapshot]').textContent);
  const assets = JSON.parse(document.querySelector('script[data-openbook-assets]').textContent).assets;
  ${plan.boot}
  const article = document.querySelector('article');
  const host = document.createElement('div');
  article.before(host);
  OpenBookViewer.mount(host, source, {assets});
  article.style.display = 'none';
});`;
    const csp = artifactPageCsp(plan, [inlineScriptHash(boot)], runtime);
    // file:// cannot load an SRI-protected sibling script. Keep the SDK's
    // fixed deferred viewer reference before the meta, then enforce the
    // hash-only policy before the boot, article and all user data.
    const scripts = bookRuntimeScripts();
    const ref = scripts.slice(0, scripts.indexOf('</script>') + '</script>'.length);
    file.contents = file.contents.replace(scripts, () => `${ref}
<meta http-equiv="Content-Security-Policy" content="${csp}" data-ob-export>
<script data-openbook-runtime-boot>${boot}</script>`).replace('</body>', () => island + '\n</body>');
  }
  if (policies.length) {
    const shared = files.find(file => file.path === BOOK_RUNTIME_FILE)!;
    shared.contents = artifactViewer(runtime, policies);
  }
  return files;
}
