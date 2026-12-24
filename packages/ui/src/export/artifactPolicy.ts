import {parse, type DefaultTreeAdapterMap} from 'parse5';
import {dataColorCss} from '../lib/dataColorVars';
import {DEFAULT_DATA_COLOR_SCHEME, type DataColorScheme, type ExportAssetEntry} from '@book.dev/sdk';
import {getLocale} from '../i18n';
import {EXPORT_ARTIFACT_CSP, escapeSrcdocAttribute} from '../lib/srcdoc';
import {inlineScriptHash, pageCsp} from './exportCsp';
import {guardArtifactScript, SCRIPT_PREFIX, SCRIPT_SUFFIX} from './guardArtifactScript';

const messages = {
  en: 'HTML artifact unavailable. This export cannot run the embedded content safely.',
  de: 'HTML-Artefakt nicht verfügbar. Dieser Export kann den eingebetteten Inhalt nicht sicher ausführen.',
  ja: 'HTML アーティファクトを表示できません。この書き出しでは埋め込みコンテンツを安全に実行できません。',
  zh: 'HTML 作品不可用。此导出文件无法安全运行嵌入的内容。',
};

type Element = DefaultTreeAdapterMap['element'];
function elements(html: string): Element[] {
  const nodes: DefaultTreeAdapterMap['node'][] = [parse(html, {sourceCodeLocationInfo: true})];
  const result: Element[] = [];
  for (const node of nodes) {
    if ('tagName' in node) result.push(node);
    if ('childNodes' in node) for (const child of node.childNodes) nodes.push(child);
  }
  return result;
}

interface Recipe {
  digest: string;
  start: number;
  end: number;
  script?: string;
  styles: string[];
  policy: string;
}

const defaultStyle = inlineScriptHash(':root { color-scheme: light; } body { background-color: white; }');
function childPolicy(scripts: string[], styles: string[]): string {
  return [
    'default-src \'none\'', 'base-uri \'none\'', 'form-action \'none\'', 'script-src-attr \'none\'',
    'script-src ' + (scripts.length ? scripts.join(' ') : '\'none\''),
    'style-src ' + [defaultStyle, ...styles].join(' '),
    'img-src data: blob:', 'media-src data: blob:', 'font-src data:', 'navigate-to \'none\'',
  ].join('; ');
}

// Only one classic HTML script is supported. Parse without a browser DOM so
// discovery cannot initiate resource loads. Never serialize the parsed tree.
function prepare(raw: string): Recipe | null {
  const html = raw.replace(/\r\n?/g, '\n');
  const styles: string[] = [];
  let script: string | undefined;
  let start = 0, end = 0;
  for (const node of elements(html)) {
    const {tagName, attrs, sourceCodeLocation: loc} = node;
    if (['iframe', 'object', 'embed', 'link', 'base', 'template'].includes(tagName)) return null;
    if (attrs.some(({name, value}) => /^on/i.test(name) || name === 'http-equiv' ||
      (['src', 'poster', 'srcset', 'action'].includes(name) && !/^data:/i.test(value)) ||
      (name === 'href' && /^\s*javascript:/i.test(value)))) return null;
    if (tagName !== 'script' && tagName !== 'style') continue;
    if (!loc?.startTag || !loc.endTag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;
    const source = html.slice(loc.startTag.endOffset, loc.endTag.startOffset);
    if (tagName === 'style') {
      if (/@import|url\(\s*['"]?https?:/i.test(source)) return null;
      styles.push(inlineScriptHash(source));
      continue;
    }
    if (script || attrs.some(a => a.name === 'src' ||
      (a.name === 'type' && !/^(?:(?:text|application)\/javascript)?$/i.test(a.value.trim())))) return null;
    const guarded = guardArtifactScript(source);
    if (!guarded) return null;
    script = inlineScriptHash(guarded);
    start = loc.startTag.endOffset;
    end = loc.endTag.startOffset;
  }
  const policy = childPolicy(script ? [script] : [], styles);
  return {digest: inlineScriptHash(raw).slice(8, -1), start, end, script, styles, policy};
}

// Plan by block reference, never by the stored MIME. Other consumers
// (notably meeting audio) can reference the very same content-addressed id.
export function artifactPolicy(entries: Record<string, ExportAssetEntry>, ids: ReadonlySet<string>) {
  if (!ids.size) return;
  const recipes = [...ids].map(id => {
    const entry = entries[id];
    const recipe = entry?.mime === 'text/html' && entry.encoding === 'utf8' ? prepare(entry.data) : null;
    return [id, recipe] as const;
  });
  const scripts = recipes.flatMap(([, r]) => r?.script ? [r.script] : []);
  const styles = recipes.flatMap(([, r]) => r?.styles ?? []);
  const label = messages[getLocale()];
  const fallback = '<p role="status">' + label + '</p>';
  // Only indices and hashes enter trusted boot code. Original bytes remain in
  // the inert island for import. Never bless changed data on the reader side.
  const plans = recipes.map(([id, r]) => [id, r && [r.digest, r.start, r.end,
    '<meta data-ob-artifact="' + escapeSrcdocAttribute(label) +
      '" http-equiv="Content-Security-Policy" content="' + escapeSrcdocAttribute(r.policy) + '">']]);
  const boot = `
  assets = Object.assign(Object.create(null), assets);
  for (const [id, plan] of ${JSON.stringify(plans).replace(/</g, '\\u003c')}) {
    const original = assets[id];
    const entry = assets[id] = {mime: 'text/html', encoding: 'utf8', data: ${JSON.stringify(fallback)}};
    if (!plan || !original || original.mime !== entry.mime || original.encoding !== entry.encoding ||
        typeof original.data !== 'string' || !window.crypto.subtle) continue;
    const raw = original.data;
    const [digest, start, end, meta] = plan;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    if (btoa(String.fromCharCode(...new Uint8Array(bytes))) !== digest) continue;
    const html = raw.replace(/\\r\\n?/g, '\\n');
    entry.data = meta + (start ? html.slice(0, start) + ${JSON.stringify(SCRIPT_PREFIX)} +
      html.slice(start, end) + ${JSON.stringify(SCRIPT_SUFFIX)} + html.slice(end) : html);
  }
`;
  return {boot, scripts, styles};
}

export type ArtifactPolicy = NonNullable<ReturnType<typeof artifactPolicy>>;

// Specialize only the exported copy. The regular viewer and every file
// without HTML artifacts remain identical. Fail closed on build format drift.
export function artifactViewer(viewer: string, policies: ArtifactPolicy[]): string {
  if (viewer.split(EXPORT_ARTIFACT_CSP).length !== 2) throw new Error('Missing viewer artifact policy');
  const policy = childPolicy(policies.flatMap(p => p.scripts), policies.flatMap(p => p.styles));
  return viewer.replace(EXPORT_ARTIFACT_CSP, () => policy);
}

export function artifactPageCsp(plan: ArtifactPolicy, scripts: string[], viewer: string, css = '', scheme: DataColorScheme = DEFAULT_DATA_COLOR_SCHEME): string {
  const injected = viewer.match(/s\.textContent=("(?:\\.|[^"\\])*");/);
  if (!injected) throw new Error('Missing viewer styles');
  const styles = [inlineScriptHash(''), inlineScriptHash(dataColorCss(scheme)), inlineScriptHash(JSON.parse(injected[1])), inlineScriptHash(css), defaultStyle, ...plan.styles];
  return pageCsp([...scripts, ...plan.scripts]).replace('style-src \'unsafe-inline\'', 'style-src ' + styles.join(' '));
}

// Preserve the static/PDF surface under a hash-only style policy. Move the
// renderer's style attributes into the one hashed stylesheet.
export function extractStaticStyles(body: string) {
  const changes: {start: number; end: number; attr: string}[] = [];
  const rules: string[] = [];
  for (const node of elements(body)) {
    const style = node.attrs.find(a => a.name === 'style');
    const loc = node.sourceCodeLocation?.attrs?.style;
    if (!style || !loc) continue;
    const key = rules.length;
    const value = style.value.replace(/[{}<>]/g, '');
    rules.push(`[data-ob-css="${key}"]{${value}}`);
    changes.push({start: loc.startOffset, end: loc.endOffset, attr: `data-ob-css="${key}"`});
  }
  for (const {start, end, attr} of changes.sort((a, b) => b.start - a.start)) {
    body = body.slice(0, start) + attr + body.slice(end);
  }
  return {body, css: rules.join('\n')};
}
