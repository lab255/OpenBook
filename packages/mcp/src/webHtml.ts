/**
 * Reading HTML from the web: parsing within limits, and small helpers for the tree.
 *
 * The page is untrusted. A few megabytes of nested or repeated tags keep an HTML parser
 * busy for minutes, and this runs inside the OpenBook server.
 */
import {isIP} from 'node:net';
import {defaultTreeAdapter, html, Parser, type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {plainText} from './plainText';
import {isPublicAddress} from './webFetch';

export type Element = Tree.Element;
export type Node = Tree.ChildNode;

/** The page holds no article that can be saved. */
export class ArticleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArticleError';
  }
}

// ── Limits ───────────────────────────────────────────────────────────────────

const MAX_DEPTH = 512; // the depth browsers stop at too
const MAX_NODES = 250_000;
const MAX_ATTRIBUTES = 200;
/** Longer than any address. The parser repeats an unclosed tag, with all it carries, in every paragraph after it. */
const MAX_ATTRIBUTE = 8_192;
const MAX_NAMES = 1_024; // class, rel and the like, which are looked at again and again
const PARSE_CHUNK = 4_096;
/** For parsing, and again for reading what was parsed. */
const WORK_MS = 4_000;
/** How long the server may be kept waiting at a time. */
const TURN_MS = 15;

export const tooComplex = (): never => {
  throw new ArticleError('The page is too large or too deeply nested to read.');
};

/** The time spent on a page, in turns, so that the server keeps answering in between. */
export class Work {
  private spent = 0;
  private since = performance.now();

  /** Whether it is time for a pause. Throws once all the time is used up. */
  due(): boolean {
    const turn = performance.now() - this.since;
    if (this.spent + turn > WORK_MS) tooComplex();
    return turn > TURN_MS;
  }

  async pause(): Promise<void> {
    if (!this.due()) return;
    this.spent += performance.now() - this.since;
    await new Promise((resolve) => setImmediate(resolve));
    this.since = performance.now();
  }

  /** Run something that yields whenever a pause is due. */
  async run<T>(steps: Generator<void, T>): Promise<T> {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      await this.pause();
    }
  }
}

/** The elements that fit, up to a limit: looking closely at each of them costs time. */
export async function pick(all: readonly Element[], work: Work, wanted: (element: Element) => boolean, limit = 50): Promise<Element[]> {
  const found: Element[] = [];
  for (let i = 0; i < all.length && found.length < limit; i += 1) {
    if (i % 200 === 0) await work.pause();
    if (wanted(all[i])) found.push(all[i]);
  }
  return found;
}

/** Inline styles that keep an element from being seen, and that make its text too small to see. */
const UNSEEN = /(^|[;\s])(display\s*:\s*none|visibility\s*:\s*(hidden|collapse))/i;
const FONT_SIZE = /(?:^|[;\s])font-size\s*:\s*([\d.]+)(r?em|%)?/i;

export async function parseHtml(source: string): Promise<Tree.Document> {
  let nodes = 0;
  let depth = 0;
  const parser = new Parser<Tree.DefaultTreeAdapterMap>({
    // As with scripts off: what is inside <noscript> is markup.
    scriptingEnabled: false,
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement: (name, namespace, attributes) => {
        nodes += 1;
        if (nodes > MAX_NODES) tooComplex();
        for (const attribute of attributes) {
          const {name: what, value} = attribute;
          if (value.length > (['class', 'id', 'rel', 'itemprop', 'role'].includes(what) ? MAX_NAMES : MAX_ATTRIBUTE)) {
            // Of a picture inside the page itself, only the start is ever looked at.
            attribute.value = value.startsWith('data:') ? value.slice(0, MAX_ATTRIBUTE) : '';
          }
        }
        // The same as `hidden`, said in another way. Pictures often wait like this for a script.
        if (name !== 'img' && attributes.some(({name: what, value}) => what === 'style' && UNSEEN.test(value)) && !attributes.some(({name: what}) => what === 'hidden')) {
          attributes.push({name: 'hidden', value: ''});
        }
        return defaultTreeAdapter.createElement(name, namespace, attributes);
      },
      onItemPush: () => {
        depth += 1;
        if (depth > MAX_DEPTH) tooComplex();
      },
      onItemPop: () => {
        depth -= 1;
      },
    },
  });
  const work = new Work();
  for (let at = 0; at < source.length; at += PARSE_CHUNK) {
    parser.tokenizer.write(source.slice(at, at + PARSE_CHUNK), false);
    // The tag being read. The parser compares each attribute with all those before it.
    const tag = Reflect.get(parser.tokenizer, 'currentToken') as {attrs?: unknown[]} | null;
    if ((tag?.attrs?.length ?? 0) > MAX_ATTRIBUTES) tooComplex();
    await work.pause();
  }
  parser.tokenizer.write('', true);
  // Text of size 0 counts as hidden too. Pictures in it don't, nor text with a size of its own:
  // pages use this to close the gaps between boxes.
  const waiting: Array<{node: Tree.Node; tiny: boolean}> = [{node: parser.document, tiny: false}];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    let {tiny} = next;
    const {node} = next;
    if (isText(node)) {
      node.value = plainText(node.value);
      if (!tiny || !node.value.trim() || !node.parentNode) continue;
      const cover = defaultTreeAdapter.createElement('span', html.NS.HTML, [{name: 'hidden', value: ''}]);
      defaultTreeAdapter.insertBefore(node.parentNode, cover, node);
      defaultTreeAdapter.detachNode(node);
      defaultTreeAdapter.appendChild(cover, node);
      continue;
    }
    const size = isElement(node) ? FONT_SIZE.exec(attr(node, 'style')) : null;
    if (size) tiny = Number(size[1]) === 0 || (tiny && (size[2] === '%' || size[2] === 'em'));
    for (const child of kids(node)) waiting.push({node: child, tiny});
    await work.pause();
  }
  return parser.document;
}

/** Decode the bytes of a page: byte order mark, then the header, then the page's own word. */
export function decodeHtml(bytes: Uint8Array, charset?: string): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const mark = start.startsWith('\u00ef\u00bb\u00bf') ? 'utf-8' : start.startsWith('\u00ff\u00fe') ? 'utf-16le' : start.startsWith('\u00fe\u00ff') ? 'utf-16be' : undefined;
  for (const label of [mark, charset, /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(start)?.[1]]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // Not a name we know: try the next.
    }
  }
  return new TextDecoder().decode(bytes);
}

// ── The tree ─────────────────────────────────────────────────────────────────

export const isElement = (node: Tree.Node): node is Element => 'tagName' in node;
export const isText = (node: Tree.Node): node is Tree.TextNode => node.nodeName === '#text';
export const kids = (node: Tree.Node): Node[] => ('childNodes' in node ? node.childNodes : []);
export const attr = (element: Element, name: string): string => element.attrs.find((entry) => entry.name === name)?.value.trim() ?? '';
export const words = (value: string): string[] => value.toLowerCase().split(/\s+/).filter(Boolean);
export const hasClass = (...names: string[]) => (element: Element): boolean => words(attr(element, 'class')).some((name) => names.includes(name));

/** The elements below a node, in reading order. */
export function* elements(node: Tree.Node): Generator<Element> {
  const waiting = kids(node).filter(isElement).reverse();
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    yield next;
    for (let i = next.childNodes.length - 1; i >= 0; i -= 1) {
      const child = next.childNodes[i];
      if (isElement(child)) waiting.push(child);
    }
  }
}

export const first = (node: Tree.Node, wanted: (element: Element) => boolean): Element | undefined => {
  for (const element of elements(node)) if (wanted(element)) return element;
  return undefined;
};

/** The element itself or the nearest one around it that fits. */
export function within(element: Element, wanted: (element: Element) => boolean): Element | undefined {
  for (let at: Tree.ParentNode | null = element; at && isElement(at); at = at.parentNode) if (wanted(at)) return at;
  return undefined;
}

const IGNORED = new Set(['script', 'style', 'noscript', 'template']);

/** Kept from the reader by the page itself. Some pages hide everything until their scripts run, so not the whole page. */
export const isHidden = (element: Element): boolean => element.tagName !== 'body' && element.tagName !== 'html' && element.attrs.some(({name}) => name === 'hidden');

/** The text of a part of a page, without what the page hides unless that is asked for too. */
export function textOf(node: Tree.Node, hidden = false): string {
  if (isText(node)) return node.value;
  if (isElement(node) && (IGNORED.has(node.tagName) || (!hidden && isHidden(node)))) return '';
  if (isElement(node) && node.tagName === 'br') return '\n';
  return kids(node).map((child) => textOf(child, hidden)).join('');
}

// ── Text and addresses ───────────────────────────────────────────────────────

/** One line of text without control characters and invisible ones. Metadata can hold anything. */
export const line = (value: unknown, max = 300): string =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' ? [...plainText(value.slice(0, max * 20)).replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim()].slice(0, max).join('') : '';

export const letters = (value: string): number => value.replace(/\s+/g, '').length;

export const httpUrl = (value: string, base: string): string | undefined => {
  try {
    const url = new URL(value, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/** Whether an address names this computer or a private network outright. A name without a dot is one of them. */
export const isLocalUrl = (address: string): boolean => {
  const host = new URL(address).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return isIP(host) ? !isPublicAddress(host) : !host.includes('.') || /\.(localhost|local|internal|lan|localdomain|home\.arpa)$/.test(host);
};

// Parameters that only say where a reader came from.
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|igshid|mc_cid|mc_eid|_hsenc|_hsmi)$/i;

/** An address without the parts that don't change what it shows. */
export function cleanAddress(address: string): string {
  const url = new URL(address);
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.href;
}

/** Equal for two addresses of the same page. For comparing, not for opening. */
export function addressKey(address: string): string {
  const url = new URL(cleanAddress(address));
  return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}
