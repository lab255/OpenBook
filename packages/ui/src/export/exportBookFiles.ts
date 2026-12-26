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
    const ids = collectExportAssetIds(page.data).artifacts;
    for (const id of ids) {
      const asset = assets.get(id);
      if (!asset) continue;
      const bytes = Uint8Array.from(atob(asset.bytesBase64), c => c.charCodeAt(0));
      entries[id] = {mime: 'text/html', encoding: 'utf8', data: new TextDecoder().decode(bytes)};
    }
    if (!Object.keys(entries).length) continue;
    const island = assetsIslandScript(entries);
    const plan = artifactPolicy(entries, ids)!;
    policies.push(plan);
    const boot = `
document.addEventListener('DOMContentLoaded', async function () {
  const article = document.querySelector('article');
  if (!article || !window.OpenBookViewer || window.__OB_NO_HYDRATE) return;
  const host = document.createElement('div');
  // React renders after mount returns. Keep the article until the viewer
  // commits, and restore it if React clears the root after a render error.
  const rendered = new MutationObserver(() => {
    article.style.display = host.querySelector('.ob-viewer') ? 'none' : '';
  });
  try {
    const source = JSON.parse(document.querySelector('script[data-openbook-snapshot]').textContent);
    let assets = JSON.parse(document.querySelector('script[data-openbook-assets]').textContent).assets;
    if (!source?.data || typeof source.data !== 'object' || !assets || typeof assets !== 'object') return;
    ${plan.boot}
    article.before(host);
    rendered.observe(host, {childList: true});
    OpenBookViewer.mount(host, source, {assets});
  } catch {
    rendered.disconnect();
    host.remove();
    article.style.display = '';
  }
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
