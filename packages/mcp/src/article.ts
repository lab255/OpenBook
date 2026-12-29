/**
 * Turning the HTML of a web page into native blocks.
 *
 * The page is only ever PARSED: nothing in it runs or loads. Nothing of the article may
 * go missing without a word, so what was kept is compared with the page at the end.
 */
import {isSafeHref, type Run, type RunAttrs} from '@book.dev/sdk';
import {
  addressKey, ArticleError, attr, cleanAddress, elements, first, hasClass, httpUrl, isElement, isHidden, isLocalUrl, isText, kids, letters, line, parseHtml, pick, textOf, tooComplex, within, words, Work,
  type Element, type Node,
} from './webHtml';
import {plainText} from './plainText';

export {addressKey, ArticleError, cleanAddress, decodeHtml} from './webHtml';

/** More than any article needs; one page must stay usable in the editor. */
const MAX_BLOCKS = 3_000;
/** Text and addresses together. A page can repeat one long address thousands of times. */
const MAX_CHARACTERS = 2_000_000;
/** Stretches of text with a formatting of their own. A long article full of links has a few thousand. */
const MAX_PIECES = 20_000;

/** A block as the write tools take it. */
export interface ArticleBlock {
  type: string;
  text?: {runs: Run[]};
  props?: Record<string, unknown>;
  children?: ArticleBlock[];
}

export interface Article {
  /** Where the page was found. The page may name another address, which can't be checked. */
  url: string;
  title: string;
  author?: string;
  site: string;
  /** `YYYY-MM-DD` */
  published?: string;
  blocks: ArticleBlock[];
  /** What a block page can't hold as it was, in plain words. */
  notKept: string[];
}

// ── What the page says about itself ──────────────────────────────────────────

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

/** The page's schema.org description of the article, if it has one. */
async function structuredData(all: readonly Element[], work: Work): Promise<Json> {
  for (const script of await pick(all, work, (element) => element.tagName === 'script' && attr(element, 'type').toLowerCase() === 'application/ld+json')) {
    let data: unknown;
    try {
      data = JSON.parse(kids(script).map((node) => (isText(node) ? node.value : '')).join(''));
    } catch {
      continue;
    }
    const entries = listOf(data).flatMap((entry) => (isJson(entry) ? [entry, ...listOf(entry['@graph'])] : []));
    const article = entries.find((entry) => isJson(entry) && listOf(entry['@type']).some((type) => /(Article|BlogPosting|Report)$/.test(String(type))));
    if (isJson(article)) return article;
  }
  return {};
}

const namesOf = (value: unknown): string =>
  line(listOf(value).slice(0, 10).map((entry) => line(isJson(entry) ? entry.name : entry)).filter((name) => name && !/^https?:/i.test(name)).join(', '));

function day(...values: string[]): string | undefined {
  for (const value of values) {
    const written = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)?.[0];
    const time = Date.parse(written ?? value);
    const year = new Date(time).getUTCFullYear();
    if (Number.isFinite(time) && year >= 1000 && year <= 9999) return written ?? new Date(time).toISOString().slice(0, 10);
  }
  return undefined;
}

/** Comments below an article. They have authors, dates and `<article>` elements of their own. */
const COMMENTS = /^((post-|user-|reader-)?comments?([-_]{1,2}(area|body|content|item|list|section|thread|wrapper))?|commentlist|respond|disqus([-_]thread)?)$/;
const isComments = (element: Element): boolean =>
  !['html', 'body', 'span', 'code', 'i', 'em'].includes(element.tagName) && [...words(attr(element, 'class')), attr(element, 'id').toLowerCase()].some((name) => COMMENTS.test(name));
const isInComments = (element: Element): boolean => within(element, isComments) !== undefined;

const WRITTEN_BY = /^(written by|posted by|by)(\s*:\s*|\s+|$)/i;

/** Who the page says wrote it, next to the title. */
async function byline(all: readonly Element[], work: Work): Promise<string> {
  const named = (element: Element): boolean => element.tagName !== 'meta' && element.tagName !== 'link' && (
    words(attr(element, 'rel')).includes('author') || words(attr(element, 'itemprop')).includes('author')
    || hasClass('author', 'byline', 'entry-author', 'post-author', 'article-author', 'p-author')(element));
  for (const element of await pick(all, work, named)) {
    await work.pause();
    if (isInComments(element)) continue;
    const name = first(element, (inner) => words(attr(inner, 'class')).includes('fn') || words(attr(inner, 'itemprop')).includes('name'));
    const text = line(textOf(name ?? element), 200).replace(/^(von|作者|著者|文)(\s*[:：]\s*|\s+|$)/i, '').replace(WRITTEN_BY, '');
    // A longer text is a portrait of the author, not a name.
    if (text && text.length <= 80) return text;
  }
  return '';
}

/** A date marked as the day of publishing, or else the page's first date that isn't about a change. */
async function publishedMark(all: readonly Element[], work: Work): Promise<string> {
  const published = (element: Element): boolean => words(attr(element, 'itemprop')).includes('datepublished') || hasClass('published', 'entry-date', 'dt-published')(element);
  for (const element of await pick(all, work, published)) {
    await work.pause();
    const date = attr(element, 'datetime') || attr(element, 'title') || line(textOf(element));
    if (day(date) && !isInComments(element)) return date;
  }
  for (const element of await pick(all, work, (one) => one.tagName === 'time' && attr(one, 'datetime') !== '')) {
    await work.pause();
    // The words beside a date say what it is about. A longer text is the page around it.
    const beside = element.parentNode ? line(textOf(element.parentNode), 101) : '';
    const about = `${attr(element, 'class')} ${beside.length <= 100 ? beside : ''}`;
    if (!isInComments(element) && !/updated|modified|changed|geändert|aktualisiert|更新|最終/i.test(about)) return attr(element, 'datetime');
  }
  return '';
}

/**
 * The title, and the site's name when the title carries it ("Moss | The Shed Papers").
 * Pages add that name for the browser tab. Their heading shows where the title itself ends.
 */
async function titleOf(all: readonly Element[], work: Work, named: string, site: string): Promise<{title: string; site?: string}> {
  const headings = (await pick(all, work, ({tagName}) => tagName === 'h1', 10)).map((element) => line(textOf(element))).filter((heading) => heading && heading !== site);
  if (!named) return {title: headings[0] ?? ''};
  for (const heading of headings) {
    const rest = named.startsWith(heading) ? named.slice(heading.length) : '';
    if (/^\s*[-–—|·»]/.test(rest)) return {title: heading, site: rest.split(/\s[-–—|·»]\s|[|]/).at(-1)?.trim()};
    if (named.endsWith(heading) && heading.length >= named.length * 0.4) return {title: heading};
  }
  return {title: named};
}

// ── Finding the article ──────────────────────────────────────────────────────

/** From the most to the least exact way pages mark their main text. */
const MAIN: ReadonlyArray<(element: Element) => boolean> = [
  (element) => words(attr(element, 'itemprop')).includes('articlebody'),
  hasClass('entry-content', 'post-content', 'article-content', 'article-body', 'article__body', 'post-body', 'story-body', 'mw-parser-output'),
  (element) => element.tagName === 'article',
  (element) => element.tagName === 'main' || attr(element, 'role') === 'main',
  (element) => element.tagName === 'body',
];

/** Parts of a page that are never its text. */
const DROPPED_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'nav', 'button', 'input', 'select', 'textarea', 'dialog', 'svg', 'canvas', 'link', 'meta', 'title', 'head',
]);
const DROPPED_CLASSES = hasClass(
  'sharedaddy', 'jp-relatedposts', 'share', 'share-buttons', 'social-share', 'related', 'related-posts', 'newsletter', 'newsletter-signup',
  'breadcrumb', 'breadcrumbs', 'advertisement', 'ad', 'ads', 'cookie-banner',
  'screen-reader-text', 'sr-only', 'visually-hidden', 'mw-editsection', 'navbox', 'toc', 'noprint',
);
const isNeverText = (element: Element): boolean =>
  DROPPED_TAGS.has(element.tagName) || isComments(element) || ['navigation', 'search', 'banner', 'contentinfo', 'complementary'].includes(attr(element, 'role'));
/** Left out by its name alone. Names can mislead, so {@link leftOut} looks at what such an element holds. */
const isDroppedByName = (element: Element): boolean =>
  DROPPED_CLASSES(element) || isHidden(element) || attr(element, 'aria-hidden') === 'true' && element.tagName !== 'img' && element.tagName !== 'figure';

/** The part of an element's text that is links, from 0 to 1, and how many links there are. */
function linksIn(element: Element, hidden = false): {share: number; links: number; average: number} {
  let links = 0;
  let linked = 0;
  for (const link of elements(element)) {
    if (link.tagName !== 'a') continue;
    links += 1;
    linked += letters(textOf(link, hidden));
  }
  return {share: linked / Math.max(1, letters(textOf(element, hidden))), links, average: linked / Math.max(1, links)};
}

/** A group of short links and little else. Only asked about where no article is marked. */
function isMenu(element: Element): boolean {
  if (!['ul', 'ol', 'div', 'table', 'p'].includes(element.tagName)) return false;
  const {share, links, average} = linksIn(element);
  return links >= 4 && average < 30 && share >= 0.85;
}

const isLink = (element: Element): boolean => element.tagName === 'a' && attr(element, 'href') !== '';

interface Page {
  url: string;
  /** What addresses on the page are relative to. */
  base: string;
  /** Forms that hold the page rather than a few fields. Some systems wrap every page in one. */
  forms: ReadonlySet<Element>;
}

const isFieldForm = (element: Element, page: Page): boolean => element.tagName === 'form' && !page.forms.has(element);

/** A box that leads to another article: its heading, or all of it, is a link to another address. */
function isTeaser(element: Element, page: Page): boolean {
  const card = within(element, ({tagName}) => tagName === 'article');
  if (!card) return false;
  const heading = first(card, ({tagName}) => /^h[1-6]$/.test(tagName));
  const link = heading && (first(heading, isLink) ?? within(heading, isLink)) || within(card, isLink);
  const target = link && httpUrl(attr(link, 'href'), page.base);
  return target !== undefined && ![page.url, page.base].some((address) => addressKey(address) === addressKey(target));
}

/** The outermost elements of a kind, in reading order, passing over parts that are never text. */
function* outermost(root: Element, page: Page, work: Work, wanted: (element: Element) => boolean): Generator<void, Element[]> {
  const found: Element[] = [];
  const waiting = [root];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    if (work.due()) yield;
    if (wanted(next)) {
      if (letters(textOf(next)) > 0) found.push(next);
      continue;
    }
    if (isNeverText(next) || isDroppedByName(next) || isFieldForm(next, page)) continue;
    for (let i = next.childNodes.length - 1; i >= 0; i -= 1) {
      const child = next.childNodes[i];
      if (isElement(child)) waiting.push(child);
    }
  }
  return found;
}

/**
 * The elements holding the article: the first kind of marker that holds a fair part of the
 * text. Sites cut a story into several of them, for example around advertisements.
 */
function* mainElements(body: Element, page: Page, work: Work): Generator<void, Element[]> {
  const size = (element: Element): number => letters(textOf(element));
  const enough = Math.min(500, size(body) * 0.2);
  for (const marker of MAIN) {
    const found = yield* outermost(body, page, work, marker);
    const own: Element[] = [];
    for (const element of found) {
      if (work.due()) yield;
      if (!isTeaser(element, page)) own.push(element);
    }
    // A front page has nothing but boxes that lead elsewhere. Take the one with the most text.
    const sizes = found.map(size);
    const parts = own.length ? own : found.slice(sizes.indexOf(Math.max(...sizes)), sizes.indexOf(Math.max(...sizes)) + 1);
    if (parts.length && parts.reduce((n, part) => n + size(part), 0) >= enough) return parts;
  }
  return [body];
}

// ── Blocks ───────────────────────────────────────────────────────────────────

const MARKS: Record<string, keyof RunAttrs> = {
  b: 'b', strong: 'b', i: 'i', em: 'i', cite: 'i', u: 'u', ins: 'u', s: 's', del: 's', strike: 's', code: 'c', kbd: 'c', samp: 'c', tt: 'c',
};
/** Elements that start on a line of their own. */
const BLOCKS = new Set([
  'address', 'article', 'aside', 'div', 'dl', 'dt', 'dd', 'fieldset', 'figcaption', 'footer', 'header', 'hgroup', 'main', 'p', 'section', 'details', 'summary',
  'center', 'caption', 'li', 'tr', 'td', 'th', 'tbody', 'thead', 'tfoot',
]);

/** Longer addresses are left out: the text of the link stays. */
const MAX_ADDRESS = 2_048;

/** The name of a picture that only holds the place of another. */
const PLACEHOLDER = /(^|[/_-])(placeholder|spacer|blank)\.(png|gif|svg|jpe?g|webp)(\?|$)/i;

/** The column of a page is about this wide. A larger picture fills it. */
const COLUMN_PX = 736;

/** A picture's own width, when it is too small to fill the column without looking blurred. */
export const pictureWidth = (pixels: number): string | undefined => (pixels >= 1 && pixels < COLUMN_PX ? `${Math.round(pixels)}px` : undefined);

/** The address from a `srcset` that is sharp on a good screen and no larger than that needs. */
function sharpest(srcset: string): string {
  const choices: Array<{address: string; size: number}> = [];
  let address = '';
  for (const part of srcset.split(/\s+/)) {
    const size = /^(\d+(?:\.\d+)?)([wx])(?:,(.*))?$/.exec(part);
    if (size && address) choices.push({address, size: Number(size[1]) * (size[2] === 'x' ? COLUMN_PX : 1)});
    address = size ? size[3] ?? '' : part;
  }
  choices.sort((a, b) => a.size - b.size);
  return (choices.find(({size}) => size >= COLUMN_PX * 2) ?? choices.at(-1))?.address ?? '';
}

/** Raised and lowered characters that exist on their own: 10<sup>6</sup> must not become 106. */
const RAISED = {from: '0123456789+-−=()ni', to: '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿⁱ'};
const LOWERED = {from: '0123456789+-−=()aeioxkmnt', to: '₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎ₐₑᵢₒₓₖₘₙₜ'};
/** Raised only for looks: 4th, 1er, 2º, ™, and marks of notes such as [a] or *. */
const ORDINARY = /^(st|nd|rd|th|er|re|e|ers|es|ème|ère|o|a|os|as|º|ª|tm|sm|®|™|©|\[.*\]|[*†‡§¶,;]+)$/i;

/** Text raised or lowered: as characters of its own where they all exist, otherwise as ^ or _ and the text. */
function shifted(value: string, raised: boolean): string {
  const text = value.trim();
  if (!text || text.length > 40 || (raised && ORDINARY.test(text))) return value;
  const {from, to} = raised ? RAISED : LOWERED;
  const at = [...text].map((character) => from.indexOf(character));
  if (!at.includes(-1)) return at.map((index) => to[index]).join('');
  return `${raised ? '^' : '_'}${/^[\p{L}\p{N}]+$/u.test(text) ? text : `(${text})`}`;
}

/** Names that documentation pages print above a piece of code. */
const CODE_LABELS = new Set([
  'bash', 'c', 'c#', 'c++', 'console', 'cpp', 'csharp', 'css', 'diff', 'go', 'graphql', 'html', 'http', 'java', 'javascript', 'js', 'json', 'jsx', 'kotlin', 'markdown',
  'php', 'powershell', 'python', 'ruby', 'rust', 'scss', 'sh', 'shell', 'sql', 'svg', 'swift', 'toml', 'ts', 'tsx', 'typescript', 'xml', 'yaml',
]);

interface Wrap {
  type: string;
  props?: Record<string, unknown>;
}
const PARAGRAPH: Wrap = {type: 'paragraph'};

type Steps = Generator<void, void>;

/** The addresses of a picture that only holds the place of another, or of the picture itself. */
type Picture = {src: string; width?: string; alt: string} | 'none' | 'late' | 'inline';

/** Walks the article once and writes its blocks in reading order, pausing whenever a pause is due. */
class BlockWriter {
  readonly blocks: ArticleBlock[] = [];
  readonly skipped = new Map<string, number>();
  private runs: Run[] = [];
  private used = 0;
  /** The picture just before, as long as no text came after it, and whether it could be found. */
  private before?: {node: Element; found: boolean; key: string; fallback: boolean | 'either'};

  /** `whole` means the page marks no article, so its menus and margins are met here too. */
  constructor(private readonly page: Page, private readonly whole: boolean, private readonly work: Work, private readonly total = {characters: 0, pieces: 0}) {}

  /** Another writer for a part that needs looking at before it is written. */
  private *inner(nodes: readonly Node[], attrs: RunAttrs): Generator<void, BlockWriter> {
    const inside = new BlockWriter(this.page, this.whole, this.work, this.total);
    yield* inside.section(nodes, attrs, PARAGRAPH);
    for (const [what, times] of inside.skipped) this.skip(what, times);
    return inside;
  }

  skip(what: string, times = 1): void {
    this.skipped.set(what, (this.skipped.get(what) ?? 0) + times);
  }

  private push(block: ArticleBlock): void {
    const size = 1 + (block.children ?? []).reduce((n, row) => n + 1 + (row.children?.length ?? 0), 0);
    this.total.characters += JSON.stringify(block.props ?? {}).length;
    // Once one is left out, so is everything after it: what is kept has no holes.
    if (this.used + size > MAX_BLOCKS || this.total.characters > MAX_CHARACTERS || this.skipped.has('blocks')) return this.skip('blocks');
    this.used += size;
    this.blocks.push(block);
  }

  /** End the current text block. */
  flush(wrap: Wrap): void {
    const {runs} = this;
    this.runs = [];
    const all = joined(trimmed(runs));
    const room = Math.max(0, MAX_PIECES - this.total.pieces);
    const text = all.length > room ? trimmed(all.slice(0, room)) : all;
    this.total.pieces += all.length;
    if (text.length) this.push({type: wrap.type, text: {runs: text}, ...(wrap.props ? {props: wrap.props} : {})});
    if (all.length > room) this.skip('blocks');
  }

  private write(text: string, attrs: RunAttrs): void {
    let value = text.replace(/[\t\n\f\r ]+/g, ' ');
    if (value.trim()) this.before = undefined;
    const last = this.runs.at(-1)?.t;
    if (last === undefined || last.endsWith(' ') || last.endsWith('\n')) value = value.replace(/^ /, '');
    if (!value) return;
    this.total.characters += value.length + (typeof attrs.a === 'string' ? attrs.a.length : 0);
    if (this.total.characters <= MAX_CHARACTERS) this.runs.push(Object.keys(attrs).length ? {t: value, a: attrs} : {t: value});
    else this.skip('blocks');
  }

  *visitAll(nodes: readonly Node[], attrs: RunAttrs, wrap: Wrap): Steps {
    for (const node of nodes) yield* this.visit(node, attrs, wrap);
  }

  /** A stretch of its own: whatever came before ends here, and it ends with itself. */
  *section(nodes: readonly Node[], attrs: RunAttrs, wrap: Wrap, around: Wrap = wrap): Steps {
    this.flush(around);
    yield* this.visitAll(nodes, attrs, wrap);
    this.flush(wrap);
  }

  private *visit(node: Node, attrs: RunAttrs, wrap: Wrap): Steps {
    if (this.work.due()) yield;
    if (isText(node)) return this.write(node.value, attrs);
    if (!isElement(node)) return;
    const tag = node.tagName;
    if (tag === 'noscript') return this.withoutScripts(node, wrap);
    if (tag === 'svg' || tag === 'canvas') return this.drawing(node);
    if (isNeverText(node) || isDroppedByName(node) || isFieldForm(node, this.page)) return;
    if (tag === 'article' && isTeaser(node, this.page)) return;
    if (this.whole && (['header', 'footer', 'aside'].includes(tag) || isMenu(node))) return;
    const children = kids(node);

    const level = /^h([1-6])$/.exec(tag)?.[1];
    if (level) return yield* this.section(children, {}, {type: 'heading', props: {level: Math.min(3, Math.max(2, Number(level)))}}, wrap);
    switch (tag) {
    case 'br': {
      if (this.runs.at(-1)?.t.endsWith('\n') && wrap.type === 'paragraph') this.flush(wrap); // an empty line
      else if (this.runs.length) this.runs.push({t: '\n'});
      return;
    }
    case 'hr': {
      this.flush(wrap);
      return this.push({type: 'divider'});
    }
    case 'pre': {
      this.flush(wrap);
      return this.code(node);
    }
    case 'blockquote':
      return yield* this.section(children, attrs, {type: 'quote'}, wrap);
    case 'ul':
    case 'ol':
    case 'menu': {
      this.flush(wrap);
      for (const item of children) {
        if (!isElement(item) || isNeverText(item) || isDroppedByName(item)) continue;
        if (first(item, (element) => element.tagName === 'ul' || element.tagName === 'ol')) this.skip('nested');
        yield* this.section(kids(item), attrs, {type: 'list', props: {kind: tag === 'ol' ? 'number' : 'bullet'}});
      }
      return;
    }
    case 'dt':
    case 'summary':
      return yield* this.section(children, {...attrs, b: true}, PARAGRAPH, wrap);
    case 'table': {
      this.flush(wrap);
      return yield* this.table(node, attrs);
    }
    case 'figure': {
      this.flush(wrap);
      return yield* this.figure(node, attrs);
    }
    case 'img': {
      const picture = this.picture(node);
      if (picture !== 'none') this.place(node, picture, wrap);
      return;
    }
    case 'video':
    case 'audio':
    case 'iframe':
    case 'embed':
    case 'object': {
      const card = this.media(node);
      if (!card) return;
      this.flush(wrap);
      return this.push(card);
    }
    case 'sup':
    case 'sub': {
      const text = textOf(node);
      const other = shifted(text, tag === 'sup');
      // A link in it is kept as a link. Notes at the end of the page can't be linked to.
      if (other === text || first(node, (element) => element.tagName === 'a' && /^[^#]/.test(attr(element, 'href')))) break;
      return this.write(other, attrs);
    }
    case 'math': // its text is unreadable without its layout; pages usually give a plain form
      return this.write(plainText(attr(node, 'alttext')) || textOf(node), attr(node, 'alttext') ? {...attrs, c: true} : attrs);
    default:
    }
    if (BLOCKS.has(tag)) {
      if (wrap.type === 'paragraph') return yield* this.section(children, attrs, wrap);
      // Several paragraphs inside a quote or a list item stay one block, on lines of their own.
      const newLine = (): void => {
        if (this.runs.length && !this.runs.at(-1)!.t.endsWith('\n')) this.runs.push({t: '\n'});
      };
      newLine();
      yield* this.visitAll(children, attrs, wrap);
      return newLine();
    }
    const mark = MARKS[tag];
    const inner: RunAttrs = mark ? {...attrs, [mark]: true} : attrs;
    const href = tag === 'a' ? attr(node, 'href') : '';
    if (href && !href.startsWith('#') && href.length <= MAX_ADDRESS) {
      const target = /^mailto:/i.test(href) ? href : httpUrl(href, this.page.base);
      if (target && isSafeHref(target)) return yield* this.visitAll(children, {...inner, a: target}, wrap);
    }
    yield* this.visitAll(children, inner, wrap);
  }

  private code(node: Element): void {
    const text = textOf(node).replace(/\r\n?/g, '\n').replace(/^\n/, '').trimEnd();
    if (!text) return;
    this.before = undefined;
    const label = this.blocks.at(-1)?.type === 'paragraph' ? blockText(this.blocks.at(-1)!).toLowerCase() : '';
    const labelled = CODE_LABELS.has(label);
    if (labelled) {
      this.blocks.pop();
      this.used -= 1;
    }
    const named = [node, ...elements(node)].slice(0, 5)
      .map((element) => /(?:^|\s)(?:(?:language|lang|highlight-source)-|brush:\s*)([\w+#.]+)/i.exec(attr(element, 'class'))?.[1]).find(Boolean) ?? (labelled ? label : undefined);
    this.total.characters += text.length;
    this.push({type: 'code', text: {runs: [{t: text}]}, ...(named ? {props: {language: named.toLowerCase()}} : {})});
  }

  private *figure(node: Element, attrs: RunAttrs): Steps {
    const caption = first(node, (element) => element.tagName === 'figcaption');
    const inside = yield* this.inner(kids(node).filter((child) => child !== caption), attrs);
    const words = caption ? line(textOf(caption), 1000) : '';
    const picture = inside.blocks.filter((block) => block.type === 'image').at(-1);
    if (picture && words) picture.props = {...picture.props, caption: words};
    for (const block of inside.blocks) this.push(block);
    if (!picture && caption && !inside.blocks.some((block) => blockText(block).includes(words))) {
      yield* this.section(kids(caption), {...attrs, i: true}, PARAGRAPH);
    }
  }

  // ── Pictures ──────────────────────────────────────────────────────────────

  /** What an `<img>` shows. Pages that load pictures late put a placeholder in `src`. */
  private picture(node: Element): Picture {
    if (['width', 'height'].some((side) => /^[0-2](px)?$/.test(attr(node, side)))) return 'none'; // a tracking pixel
    const around = node.parentNode && isElement(node.parentNode) && node.parentNode.tagName === 'picture' ? node.parentNode : undefined;
    const source = around && kids(around).find((child): child is Element => isElement(child) && child.tagName === 'source');
    const candidates = [
      sharpest(attr(node, 'data-srcset') || attr(node, 'data-lazy-srcset') || attr(node, 'srcset')),
      ...['data-src', 'data-lazy-src', 'data-original', 'src'].map((name) => attr(node, name)),
      source ? sharpest(attr(source, 'data-srcset') || attr(source, 'srcset')) || (attr(source, 'data-srcset') || attr(source, 'srcset')).split(/\s/)[0] : '',
      // Other scripts have other names for it.
      ...node.attrs.filter(({name, value}) => name.startsWith('data-') && /^[^\s{}[\]]+\.(png|jpe?g|gif|webp|avif)(\?\S*)?$/i.test(value.trim())).map(({value}) => value.trim()),
    ];
    const src = candidates.filter((value) => value && value.length <= MAX_ADDRESS && !PLACEHOLDER.test(value)).map((value) => httpUrl(value, this.page.base)).find(Boolean);
    const width = pictureWidth(Number(/^\d+(?=(px)?$)/.exec(attr(node, 'width'))?.[0]));
    if (src) return {src, alt: line(attr(node, 'alt'), 1000), ...(width ? {width} : {})};
    return attr(node, 'src').startsWith('data:') && attr(node, 'src').length > 2000 ? 'inline' : 'late';
  }

  /** Put a picture on the page, unless it is the same one as just before. */
  private place(node: Element, picture: Exclude<Picture, 'none'>, wrap: Wrap, fallback = false): void {
    const {before} = this;
    if (typeof picture === 'string') {
      if (before?.found && (before.fallback || PLACEHOLDER.test(attr(node, 'src')))) return; // its real picture came first
      this.skip(picture);
      // A placeholder may stand beside the real picture, as well as before a <noscript>.
      this.before = {node, found: false, key: picture, fallback: PLACEHOLDER.test(attr(node, 'src')) ? 'either' : fallback};
      return;
    }
    // The name alone: the two often differ in size.
    const key = new URL(picture.src).pathname.replace(/^.*\//, '').replace(/([-_]\d+x\d*)?(\.\w+)*$/, '');
    if (before && before.fallback !== fallback) {
      if (!before.found) this.skip(before.key, -1);
      else if (before.key === key || (fallback && previousElement(within(node, ({tagName}) => tagName === 'noscript')!) === before.node)) return;
    }
    this.before = {node, found: true, key, fallback};
    // It would be loaded from the reader's own network each time the page is opened.
    if (isLocalUrl(picture.src)) return this.skip('local');
    this.flush(wrap);
    this.push({type: 'image', props: {...picture}});
  }

  /** `<noscript>` holds the real picture for readers without scripts, and requests to turn them on. */
  private withoutScripts(node: Element, wrap: Wrap): void {
    let looked = 0;
    for (const element of elements(node)) {
      if ((looked += 1) > 50) return;
      if (element.tagName !== 'img') continue;
      const picture = this.picture(element);
      if (typeof picture !== 'string') this.place(element, picture, wrap, true);
    }
  }

  /** Drawings can't be kept. Most are icons, which nobody misses. */
  private drawing(node: Element): void {
    if (node.tagName === 'canvas') return this.skip('scripted');
    if (Number.parseFloat(attr(node, 'width')) >= 200 && !attr(node, 'width').endsWith('%') || first(node, ({tagName}) => tagName === 'text')) this.skip('drawing');
  }

  /** A link card for something a page can't hold itself. Null for what isn't content. */
  private media(node: Element): ArticleBlock | null {
    // Older pages name the film of an <object> in a <param> or in an <embed> inside it.
    const source = first(node, (element) => ['source', 'embed', 'iframe'].includes(element.tagName) && attr(element, 'src') !== '');
    const film = first(node, (element) => element.tagName === 'param' && /^(movie|src)$/i.test(attr(element, 'name')) && attr(element, 'value') !== '');
    const address = attr(node, 'src') || attr(node, 'data-src') || attr(node, 'data') || (source ? attr(source, 'src') : film ? attr(film, 'value') : '');
    const url = address && address.length <= MAX_ADDRESS ? httpUrl(address, this.page.base) : undefined;
    if (!url) {
      this.skip('scripted');
      return null;
    }
    const {hostname, pathname} = new URL(url);
    const host = hostname.replace(/^www\./, '');
    const youtube = /^(youtube(-nocookie)?|m\.youtube)\.com$/.test(host) ? /^\/(?:embed|v)\/([\w-]{6,20})/.exec(pathname)?.[1] : undefined;
    const vimeo = host === 'player.vimeo.com' ? /^\/video\/(\d+)/.exec(pathname)?.[1] : undefined;
    const title = line(attr(node, 'title')) || line(attr(node, 'aria-label'));
    const card = (kind: string, target: string): ArticleBlock =>
      ({type: 'linkcard', props: {title: title || kind, url: target, description: title ? kind : 'From the original page'}});
    if (youtube || vimeo) this.skip('video');
    else this.skip(node.tagName === 'video' ? 'video' : node.tagName === 'audio' ? 'audio' : 'embed');
    if (youtube) return card('Video on YouTube', `https://www.youtube.com/watch?v=${youtube}`);
    if (vimeo) return card('Video on Vimeo', `https://vimeo.com/${vimeo}`);
    if (node.tagName === 'video') return card('Video', url);
    if (node.tagName === 'audio') return card('Audio', url);
    return card(`Embedded from ${host}`, url);
  }

  private *table(node: Element, attrs: RunAttrs): Steps {
    const rows: Element[] = [];
    let header = false;
    for (const part of kids(node)) {
      if (!isElement(part)) continue;
      if (part.tagName === 'caption') yield* this.section(kids(part), {...attrs, b: true}, PARAGRAPH);
      for (const row of part.tagName === 'tr' ? [part] : kids(part)) if (isElement(row) && row.tagName === 'tr') rows.push(row);
    }
    const cellsOf = (row: Element): Element[] => kids(row).filter((cell): cell is Element => isElement(cell) && (cell.tagName === 'td' || cell.tagName === 'th'));
    const widest = Math.max(0, ...rows.map((row) => cellsOf(row).length));
    // A table that only arranges the page: read it as text.
    const layout = attr(node, 'role') === 'presentation' || widest < 2 || first(node, (element) => element.tagName === 'table') !== undefined;
    if (layout) {
      for (const row of rows) for (const cell of cellsOf(row)) yield* this.section(kids(cell), attrs, PARAGRAPH);
      return;
    }
    if (rows.length > MAX_BLOCKS / 3) return this.skip('table');
    // Lay the cells out on a grid. A cell that spans others keeps its text in the first.
    const grid: Array<Array<Run[] | undefined>> = rows.map(() => []);
    const pictures: ArticleBlock[] = [];
    let spans = false;
    let filled = 0;
    for (const [y, row] of rows.entries()) {
      let x = 0;
      for (const cell of cellsOf(row)) {
        while (grid[y][x] !== undefined) x += 1;
        const inside = yield* this.inner(kids(cell), attrs);
        const runs: Run[] = [];
        for (const block of inside.blocks) {
          if (block.text) runs.push(...(runs.length ? [{t: '\n'}] : []), ...block.text.runs);
          else pictures.push(block);
        }
        const wide = Math.min(50, Math.max(1, Number(attr(cell, 'colspan')) || 1));
        const tall = Math.min(rows.length - y, Math.max(1, Number(attr(cell, 'rowspan')) || 1));
        if (wide > 1 || tall > 1) spans = true;
        filled += wide * tall;
        if (filled > MAX_BLOCKS) return this.skip('table');
        for (let dy = 0; dy < tall; dy += 1) for (let dx = 0; dx < wide; dx += 1) grid[y + dy][x + dx] = dy || dx ? [] : joined(runs);
        x += wide;
      }
      if (y === 0) header = cellsOf(row).every((cell) => cell.tagName === 'th') || (row.parentNode as Element | null)?.tagName === 'thead';
    }
    const width = Math.max(...grid.map((row) => row.length));
    if (width * rows.length > MAX_BLOCKS) return this.skip('table');
    if (spans) this.skip('spans');
    this.push({
      type: 'table',
      children: grid.map((row, y) => ({
        type: 'row',
        ...(y === 0 && header ? {props: {header: true}} : {}),
        children: Array.from({length: width}, (_, x) => ({type: 'cell', text: {runs: row[x] ?? []}})),
      })),
    });
    for (const picture of pictures) this.push(picture);
  }
}

/** Runs without space around them or an empty line at the end. */
function trimmed(runs: Run[]): Run[] {
  const out = runs.map((run) => ({...run}));
  while (out.length && !(out[0].t = out[0].t.trimStart())) out.shift();
  while (out.length && !(out[out.length - 1].t = out[out.length - 1].t.trimEnd())) out.pop();
  return out;
}

/** The same runs, with neighbours of one formatting made into one: a page can cut a word into thousands. */
function joined(runs: Run[]): Run[] {
  const same = (a: RunAttrs = {}, b: RunAttrs = {}): boolean => {
    const names = Object.keys(a) as Array<keyof RunAttrs>;
    return a === b || (names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]));
  };
  const out: Array<{a?: RunAttrs; parts: string[]}> = [];
  for (const {t, a} of runs) {
    const last = out.at(-1);
    if (last && same(last.a, a)) last.parts.push(t);
    else out.push({...(a ? {a} : {}), parts: [t]});
  }
  return out.map(({a, parts}) => ({t: parts.join(''), ...(a ? {a} : {})}));
}

/** The element right before another one, with nothing but space between them. */
function previousElement(element: Element): Element | undefined {
  const around = element.parentNode ? kids(element.parentNode) : [];
  for (let i = around.indexOf(element) - 1; i >= 0; i -= 1) {
    const node = around[i];
    if (isElement(node)) return node;
    if (isText(node) && node.value.trim()) return undefined;
  }
  return undefined;
}

const blockText = (block: ArticleBlock): string => (block.text?.runs ?? []).map(({t}) => t).join('');
const plural = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

function keptNotes(skipped: ReadonlyMap<string, number>): string[] {
  const n = (what: string): number => skipped.get(what) ?? 0;
  return [
    n('video') ? `${plural(n('video'), 'video is a link card', 'videos are link cards')}, not a copy.` : '',
    n('audio') ? `${plural(n('audio'), 'recording is a link card', 'recordings are link cards')}, not a copy.` : '',
    n('embed') ? `${plural(n('embed'), 'embedded element is a link card', 'embedded elements are link cards')}.` : '',
    n('scripted') ? `${plural(n('scripted'), 'embedded element is', 'embedded elements are')} missing, because the page fills ${n('scripted') === 1 ? 'it' : 'them'} in with scripts.` : '',
    n('inline') ? `${plural(n('inline'), 'picture is', 'pictures are')} missing, because the page carries ${n('inline') === 1 ? 'it' : 'them'} inside its own code.` : '',
    n('late') ? `${plural(n('late'), 'picture is', 'pictures are')} missing, because the page doesn't say where ${n('late') === 1 ? 'it is' : 'they are'} without running scripts.` : '',
    n('drawing') ? `${plural(n('drawing'), 'drawing is', 'drawings are')} missing. Vector drawings can't be kept.` : '',
    n('local') ? `${plural(n('local'), 'picture was', 'pictures were')} left out, because ${n('local') === 1 ? 'it points' : 'they point'} to a private network.` : '',
    n('nested') ? 'Lists inside lists became one flat list.' : '',
    n('spans') ? 'Table cells that span several rows or columns were split up.' : '',
    n('table') ? `${plural(n('table'), 'very large table is', 'very large tables are')} missing.` : '',
    n('blocks') ? `The end is missing: only the first ${MAX_BLOCKS} blocks, 2 million characters or 20,000 changes of formatting are kept.` : '',
  ].filter(Boolean);
}

// ── Whether it is all there ──────────────────────────────────────────────────

/** Fewer words than this are labels, a byline or the like. */
const FEW_WORDS = 20;
/** Boxes beside an article that are not part of it, unless they hold a lot of text. */
const BESIDE = /(^|[-_])(sidebar|widgets?|footer|promo|related|recommend(ed|ations?)|teasers?|share|social|cookies?|consent|subscribe|newsletter|toc|menu)($|[-_])/;

/** Words of any script. In scripts without spaces, each character counts as one. */
const wordsIn = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\P{L}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\p{N}+/gu) ?? [];

/**
 * Compare the words of the page with those that were kept, and say what is not there. This
 * reads the page again by itself, so that a mistake in finding or writing the article shows.
 */
function* leftOut(body: Element, parts: ReadonlySet<Element>, kept: string[], page: Page, whole: boolean, work: Work): Generator<void, string[]> {
  const stock = new Map<string, number>();
  for (const text of kept) {
    if (work.due()) yield;
    for (const word of wordsIn(text)) stock.set(word, (stock.get(word) ?? 0) + 1);
  }
  const around = new Set<Element>();
  for (const part of parts) within(part, (element) => !around.add(element));
  let lost = 0;
  let hidden = 0;
  let hiddenPictures = 0;
  let start = '';
  let stretch = '';
  const end = (): void => {
    const found = wordsIn(stretch);
    let missing = 0;
    for (const word of found) {
      const left = stock.get(word) ?? 0;
      if (left > 0) stock.set(word, left - 1);
      else missing += 1;
    }
    if (missing >= 5 && !start) start = line(stretch, 60);
    lost += missing;
    stretch = '';
  };
  // Small, or mostly links: a menu, a button, an invitation to share.
  const isMinor = (element: Element): boolean => wordsIn(textOf(element, true)).length < 100 || linksIn(element, true).share >= 0.5;
  function* read(node: Node, inside: boolean): Steps {
    if (work.due()) yield;
    if (isText(node)) {
      stretch += node.value;
      return;
    }
    if (!isElement(node) || isNeverText(node) || node.tagName === 'math' || (node.tagName === 'article' && !around.has(node) && isTeaser(node, page))) return;
    if (parts.has(node)) return end();
    if (!around.has(node)) {
      if ((isDroppedByName(node) && !isHidden(node) || isFieldForm(node, page)) && isMinor(node)) return;
      if ((!inside || whole) && (['header', 'footer', 'aside'].includes(node.tagName) || isMenu(node)
        || [...words(attr(node, 'class')), attr(node, 'id').toLowerCase()].some((name) => BESIDE.test(name)) && isMinor(node))) return;
    }
    if (isHidden(node)) {
      if (!inside && isMinor(node)) return;
      hidden += wordsIn(textOf(node, true)).length;
      for (const element of [node, ...elements(node)]) if (inside && element.tagName === 'img') hiddenPictures += 1;
      return;
    }
    const apart = BLOCKS.has(node.tagName) || /^(h[1-6]|ul|ol|table|pre|blockquote|figure|br|hr|img|iframe)$/.test(node.tagName);
    if (apart) end();
    if (node.tagName === 'sup' || node.tagName === 'sub') stretch += shifted(textOf(node), node.tagName === 'sup');
    else for (const child of kids(node)) yield* read(child, inside);
    if (apart) end();
  }
  // The article first: what its text used up can't hide something missing beside it.
  for (const part of parts) for (const child of kids(part)) yield* read(child, true);
  end();
  if (!parts.has(body)) yield* read(body, false);
  end();
  const notes: string[] = [];
  // Not quoted: it may be hidden from people because it is meant for whoever reads this.
  if (hidden >= FEW_WORDS || hiddenPictures) {
    const what = [hidden >= FEW_WORDS || !hiddenPictures ? `about ${hidden} words` : '', hiddenPictures ? plural(hiddenPictures, 'picture', 'pictures') : ''].filter(Boolean).join(' and ');
    notes.push(`The page hides ${what} from its readers, perhaps until something is clicked. That was left out.`);
  }
  if (lost >= FEW_WORDS) notes.unshift(`About ${lost} words of the page were left out${start ? `, starting with ${JSON.stringify(start)}` : ''}. They may belong to the article: compare with the original.`);
  return notes;
}

function textsOf(blocks: readonly ArticleBlock[]): string[] {
  return blocks.flatMap((block) => [blockText(block), ...['caption', 'language', 'title'].map((name) => String(block.props?.[name] ?? '')), ...textsOf(block.children ?? [])]).filter(Boolean);
}

/** Read an article out of a page's HTML. `address` is where the page was found. */
export async function readArticle(html: string, address: string): Promise<Article> {
  try {
    return await read(html, address);
  } catch (error) {
    // Misnested tags can build a tree deeper than the parser's own limit.
    if (error instanceof RangeError) return tooComplex();
    throw error;
  }
}

async function read(html: string, address: string): Promise<Article> {
  const document = await parseHtml(html);
  const work = new Work();
  const all = [...elements(document)];
  const meta = new Map<string, string>();
  for (const element of await pick(all, work, ({tagName}) => tagName === 'meta', 500)) {
    const name = (attr(element, 'property') || attr(element, 'name') || attr(element, 'itemprop')).toLowerCase();
    if (name && !meta.has(name) && attr(element, 'content')) meta.set(name, attr(element, 'content'));
  }
  const say = (name: string): string => line(meta.get(name));
  const data = await structuredData(all, work);
  const one = async (wanted: (element: Element) => boolean): Promise<Element | undefined> => (await pick(all, work, wanted, 1))[0];
  const titleTag = await one(({tagName}) => tagName === 'title');
  const baseTag = await one((element) => element.tagName === 'base' && attr(element, 'href') !== '');

  const url = cleanAddress(address);
  // The headline comes last: some sites put a description there.
  const named = await titleOf(all, work, say('og:title') || (titleTag ? line(textOf(titleTag)) : '') || line(data.headline), say('og:site_name'));
  const title = named.title || new URL(url).hostname;
  const authorTag = say('author') || say('article:author') || say('dc.creator');
  const author = (namesOf(data.author) || (/^https?:/i.test(authorTag) ? '' : authorTag)).replace(WRITTEN_BY, '') || await byline(all, work);
  const site = say('og:site_name') || named.site || namesOf(data.publisher) || new URL(url).hostname.replace(/^www\./, '');
  const published = day(line(data.datePublished), say('article:published_time'), say('datepublished'), say('date'), say('dc.date'), await publishedMark(all, work));

  const body = await one(({tagName}) => tagName === 'body');
  const pageLetters = body ? letters(textOf(body)) : 0;
  const forms = await pick(all, work, ({tagName}) => tagName === 'form', 20);
  const page: Page = {
    url, base: (baseTag && httpUrl(attr(baseTag, 'href'), address)) || address,
    forms: new Set(forms.filter((form) => letters(textOf(form)) * 2 >= pageLetters)),
  };
  const parts = body ? await work.run(mainElements(body, page, work)) : [];
  const whole = parts[0] === body;
  const writer = new BlockWriter(page, whole, work);
  for (const part of parts) await work.run(writer.section(kids(part), {}, PARAGRAPH));
  const {blocks} = writer;
  const texts = textsOf(blocks);
  // The title is the page's name already.
  const same = (value: string): string => value.replace(/^[\d.]+\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const at = blocks.slice(0, 5).findIndex((block) => block.type === 'heading' && same(blockText(block)) === same(title));
  if (at >= 0) blocks.splice(at, 1);
  if (blocks.reduce((n, block) => n + letters(blockText(block)), 0) < 80 && !blocks.some(({type}) => type === 'table')) {
    throw new ArticleError('There is no article text on that page. It may need a sign-in, or build itself with scripts, which are never run here.');
  }
  const notKept = keptNotes(writer.skipped);
  // When the end or a table is missing, the notes say so already.
  const missing = body && !writer.skipped.has('blocks') && !writer.skipped.has('table')
    ? await work.run(leftOut(body, new Set(parts), [...texts, title, title, author, site, published ?? ''], page, whole, work)) : [];
  notKept.unshift(...missing);
  return {url, title, ...(author ? {author} : {}), site, ...(published ? {published} : {}), blocks, notKept};
}
