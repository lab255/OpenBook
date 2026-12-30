/** Turning a web page into blocks: a page written for this test, and pages made to break the reader. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {blockTreeError, invalidBlockTreeProps} from '@book.dev/sdk';
import {addressKey, ArticleError, decodeHtml, readArticle, type ArticleBlock} from '../src/article';
import {readArticleApart} from '../src/articleReader';
import {plainText} from '../src/plainText';

let passed = 0;
const check = async (label: string, test: () => void | Promise<void>): Promise<void> => {
  await test();
  passed += 1;
  console.log(`  ✓ ${label}`);
};
const FOUND = 'https://www.shed.test/moss/?ref=home';
const fixture = readFileSync(new URL('./fixtures/article.html', import.meta.url), 'utf8');
const filler = `<p>${'Some words to read. '.repeat(20)}</p>`;
const plain = (block: ArticleBlock): string => (block.text?.runs ?? []).map(({t}) => t).join('');

const article = await readArticle(fixture, FOUND);
const {blocks} = article;
const find = (text: string): ArticleBlock => {
  const block = blocks.find((candidate) => plain(candidate).includes(text));
  assert.ok(block, `no block contains "${text}"`);
  return block;
};

await check('title, authors, site, date and address', () => {
  assert.equal(article.title, 'Growing moss on a north wall');
  assert.equal(article.author, 'Ada Fern, Bo Lichen');
  assert.equal(article.site, 'The Shed Papers');
  assert.equal(article.published, '2026-03-14');
  assert.equal(article.url, FOUND);
});
await check('the blocks are valid native blocks', () => {
  assert.equal(blockTreeError(blocks), null);
  assert.equal(invalidBlockTreeProps(blocks), null);
});
await check('menus, scripts, buttons and the repeated title are left out', () => {
  const all = JSON.stringify(blocks);
  for (const text of ['Menu entry', 'script-ran', 'javascript:', 'Share this', 'Please turn on', 'nobody', 'Growing moss on a north wall', 'pixel.gif']) {
    assert.ok(!all.includes(text), `"${text}" should be gone`);
  }
});
await check('bold, italic and links survive, and marks in the text stay literal', () => {
  assert.deepEqual(find('Moss asks for').text!.runs, [
    {t: 'Moss asks for '}, {t: 'shade', a: {b: true}}, {t: ', '}, {t: 'patience', a: {i: true}}, {t: ' and a '},
    {t: 'little ', a: {a: 'https://www.shed.test/water?a=1&b=2'}}, {t: 'water', a: {b: true, a: 'https://www.shed.test/water?a=1&b=2'}},
    {t: '. Literal *stars* and `ticks` stay as they are.'},
  ]);
});
await check('a script link becomes plain text', () => {
  assert.ok(find('must not work').text!.runs.every(({a}) => !a?.a));
});
await check('headings, lists, quotes, code and dividers', () => {
  assert.deepEqual(find('What you need').props, {level: 2});
  assert.deepEqual(find('The mix').props, {level: 3});
  assert.deepEqual(blocks.filter(({type}) => type === 'list').map((block) => [block.props!.kind, plain(block)]), [
    ['bullet', 'A wall'], ['bullet', 'Buttermilk'], ['bullet', 'about half a litre'], ['number', 'Blend.'], ['number', 'Brush on.'],
  ]);
  assert.deepEqual(blocks.filter(({type}) => type === 'quote').map(plain), ['It grows when you stop looking.\nMostly.']);
  const code = blocks.find(({type}) => type === 'code')!;
  assert.equal(plain(code), 'const mix = {\n  moss: 1,   // handful\n};');
  assert.deepEqual(code.props, {language: 'js'});
  assert.equal(blocks.filter(({type}) => type === 'divider').length, 1);
});
await check('pictures keep their place, caption and description, also when loaded late', () => {
  assert.deepEqual(blocks.filter(({type}) => type === 'image').map(({props}) => props), [
    {src: 'https://www.shed.test/pictures/wall.png', alt: 'A green wall', width: '600px', caption: 'The wall in April'},
    {src: 'https://www.shed.test/pictures/late.png', alt: 'Loaded late'},
  ]);
  const at = blocks.findIndex(({props}) => props?.alt === 'Loaded late');
  assert.deepEqual([plain(blocks[at - 1]), plain(blocks[at + 1])], ['Text before', 'and after.']);
});
await check('a table is square, with its header and spanned cells', () => {
  const table = blocks.find(({type}) => type === 'table')!;
  assert.deepEqual(table.children!.map((row) => row.children!.map(plain)), [
    ['Month', 'Height', 'Note'], ['April', '2 mm', 'dry spell'], ['May', '3 mm', ''], ['June', '', 'more'],
  ]);
  assert.deepEqual(table.children!.map(({props}) => props?.header ?? false), [true, false, false, false]);
});
await check('videos and embeds become link cards, and the notes say so', () => {
  assert.deepEqual(blocks.filter(({type}) => type === 'linkcard').map(({props}) => [props!.title, props!.url]), [
    ['Moss in a minute', 'https://www.youtube.com/watch?v=abcDEF12345'], ['Embedded from maps.example', 'https://maps.example/embed?wall=1'],
  ]);
  assert.deepEqual(article.notKept, [
    '1 video is a link card, not a copy.', '1 embedded element is a link card.', 'Lists inside lists became one flat list.',
    'Table cells that span several rows or columns were split up.',
  ]);
});
await check('line breaks and definitions', () => {
  assert.equal(plain(find('Loose text')), 'Loose text\nwith a break');
  assert.equal(plain(find('new paragraph')), 'and a new paragraph.');
  assert.deepEqual(find('Rhizoid').text!.runs, [{t: 'Rhizoid', a: {b: true}}]);
});

await check('a page cannot pass itself off as another address', async () => {
  const html = `<link rel=canonical href="https://shed.test/other"><meta property="og:url" content="https://shed.test/other"><article>${filler}</article>`;
  assert.equal((await readArticle(html, 'https://shed.test/moss?utm_medium=x#top')).url, 'https://shed.test/moss');
});
await check('addresses of the same page compare equal', () => {
  assert.equal(addressKey('http://www.shed.test/moss/?utm_source=a#b'), addressKey('https://shed.test/moss'));
  assert.notEqual(addressKey('https://shed.test/?p=1'), addressKey('https://shed.test/?p=2'));
});
await check('without markers the body is read, minus the page around it', async () => {
  const {blocks: found, title, site, author} = await readArticle(`<title>Bare</title><header>Top</header>${filler}<aside>Side</aside><footer>End</footer>`, 'https://bare.test/x');
  assert.deepEqual([found.length, title, site, author], [1, 'Bare', 'bare.test', undefined]);
});
await check('metadata cannot carry control characters or endless text', async () => {
  const {title, author} = await readArticle(`<script type="application/ld+json">{"@type":"Article","headline":"a\\u0000\\u001b[31mb\\nc","author":"${'x'.repeat(9000)}"}</script>${filler}`, 'https://bare.test/x');
  assert.equal(title, 'a [31mb c');
  assert.equal(author!.length, 300);
});
await check('old text encodings are read as the page or the header says', () => {
  assert.equal(decodeHtml(new Uint8Array([0x82, 0xa0]), 'shift_jis'), 'あ');
  assert.equal(decodeHtml(Buffer.concat([Buffer.from('<meta charset="windows-1252">'), Buffer.from([0xe9])])).at(-1), 'é');
  assert.equal(decodeHtml(Buffer.from('é'), 'no-such-charset'), 'é');
});
const inArticle = async (html: string): Promise<ArticleBlock[]> => (await readArticle(`<article>${html}${filler}</article>`, 'https://bare.test/x')).blocks.slice(0, -1);
await check('of several sizes of a picture the sharp one is taken, at the width the page shows it', async () => {
  const picture = async (attributes: string): Promise<unknown[]> => {
    const {src, width} = (await inArticle(`<img ${attributes}>`))[0].props!;
    return [String(src).replace('https://bare.test/', ''), width];
  };
  assert.deepEqual(await picture('src=s.png width=220 srcset="m.png 1.5x, l.png 2x"'), ['l.png', '220px']);
  assert.deepEqual(await picture('src=s.png width="100%" srcset="a.png 480w,b.png 1600w, c.png 5000w"'), ['b.png', undefined]);
  assert.deepEqual(await picture('src=s.png width=1200 srcset="a,b.png 480w , c.png 960w"'), ['c.png', undefined]);
  assert.deepEqual(await picture('src=s.png width=90px srcset="m.png"'), ['s.png', '90px']);
  assert.equal((await inArticle('<p>One</p><img src="/static/grey-placeholder.png"><img src="/blank.gif?v=1"><img src="/blank-wall.png" alt="A wall">')).map(({props}) => props?.alt).join('|'), '|A wall');
  assert.deepEqual(await picture('src="data:image/gif;base64,AA" data-srcset="late.png 700w"'), ['late.png', undefined]);
});
await check('raised and lowered text keeps its meaning', async () => {
  const [block] = await inArticle('<p>10<sup>6</sup>, 10<sup>-6</sup>, H<sub>2</sub>O, x<sup>2</sup>, e<sup>2k</sup>, A<sup>T</sup>, x<sub>max, 1</sub>, the 4<sup>th</sup>, a note<sup><a href="#n">12</a></sup><sup>[a]</sup> and one<sup><a href="/n">3</a></sup>');
  assert.equal(plain(block), '10⁶, 10⁻⁶, H₂O, x², e^2k, A^T, x_(max, 1), the 4th, a note¹²[a] and one3');
});

// ── Nothing goes missing without a word ──────────────────────────────────────
const sentences = (name: string, n = 12): string => `<p>${Array.from({length: n}, (_, i) => `The ${name} part tells ${name}${i} things about moss.`).join(' ')}</p>`;
const readPage = async (html: string): Promise<{text: string; notes: string}> => {
  const found = await readArticle(`<body>${html}</body>`, 'https://bare.test/x');
  return {text: JSON.stringify(found.blocks), notes: found.notKept.join('\n')};
};
await check('an article cut into several pieces is kept whole, in order', async () => {
  const pieces: Record<string, string> = {
    'content blocks': `<div class="entry-content">${sentences('first')}</div><div class="ad-slot">Buy!</div><div class="entry-content">${sentences('second')}</div>`,
    'articles': `<article><h2>Part 1</h2>${sentences('first')}</article><article><h2>Part 2</h2>${sentences('second')}</article>`,
    'unequal pieces': `<div class="post-body">${sentences('first', 1)}</div><div class="post-body">${sentences('second', 40)}</div>`,
    'pieces inside one another': `<article>${sentences('first')}<article>${sentences('second')}</article></article>`,
  };
  for (const [name, html] of Object.entries(pieces)) {
    const {text, notes} = await readPage(html);
    assert.ok(text.includes('first0') && text.indexOf('first0') < text.indexOf('second0'), name);
    assert.equal(text.split('second0').length, 2, `${name}: once`);
    assert.equal(notes, '', name);
  }
});
await check('boxes that lead to other articles, and comments, are not part of it', async () => {
  const {text, notes} = await readPage(`<main><article><h1><a href="/x">Moss</a></h1>${sentences('own')}</article>
    <article><h3><a href="/other">Other news</a></h3>${sentences('teaser', 4)}</article><a href="/third"><article><h3>Third</h3>${sentences('teaser', 4)}</article></a>
    <ol class="comment-list"><li><article class="comment-body">${sentences('comment', 30)}</article></li></ol></main>`);
  assert.ok(text.includes('own0') && !text.includes('teaser') && !text.includes('comment0'));
  assert.equal(notes, '');
});
await check('text of the page that was not kept is counted and named', async () => {
  const beside = await readPage(`<div class="entry-content">${sentences('main', 40)}</div><section><h2>The rest of the story</h2>${sentences('rest')}</section>`);
  assert.match(beside.notes, /^About \d{2,3} words of the page were left out, starting with "The rest of the story"/);
  // Names mislead: here one that usually marks an advertisement holds the text.
  for (const wrap of ['<div class="ad">', '<div class="related">']) {
    assert.match((await readPage(`<article>${sentences('main', 40)}${wrap}${sentences('lost', 15)}</div></article>`)).notes, /words of the page were left out, starting with "The lost part/, wrap);
  }
  const small = await readPage(`<header><a href="/">Home</a></header><article>${sentences('main')}<div class="share">Share this with friends</div></article><footer>${sentences('footer')}</footer>`);
  assert.equal(small.notes, '');
});
await check('text the page hides from its readers is left out, counted and not quoted', async () => {
  for (const style of ['display:none', 'color:red; DISPLAY : none !important', 'visibility:hidden', 'font-size:0', 'font-size: 0.0px;', 'font-size:0em']) {
    const {text, notes} = await readPage(`<article>${sentences('main', 40)}<div style="${style}">${sentences('secret')}</div></article>`);
    assert.ok(text.includes('main0') && !text.includes('secret'), style);
    assert.match(notes, /^The page hides about \d+ words from its readers.*left out\.$/, style);
  }
  const attribute = await readPage(`<article>${sentences('main', 40)}<div hidden>${sentences('secret')}<img src=/a.png></div></article>`);
  assert.match(attribute.notes, /^The page hides about \d+ words and 1 picture from/);
  // Also where text is taken as a whole: code, captions, the author.
  const inside = await readPage(`<article><p class=byline>Ada <i style="display:none">secret</i></p>${sentences('main')}<pre>one()<b style="font-size:0">secret</b></pre><figure><img src=/a.png><figcaption>A wall<span style="display:none">secret</span></figcaption></figure></article>`);
  assert.ok(!inside.text.includes('secret') && inside.text.includes('one()') && inside.text.includes('A wall'));
  // Not hidden: boxes that close a gap, a size of its own, and pictures waiting for a script.
  const shown = await readPage(`<article>${sentences('main')}<div style="font-size:0"><img src=/a.png><p style="font-size:16px">${'Seen by all. '.repeat(20)}</p></div><img style="display:none" data-src=/b.png src=data:,></article>`);
  assert.ok(shown.text.includes('Seen by all') && shown.text.includes('/a.png') && shown.text.includes('/b.png'));
  assert.equal(shown.notes, '');
  assert.equal((await readPage(`<ul style="display:none"><li><a href=/a>Menu</a></li></ul><article>${sentences('main')}</article>`)).notes, '');
  assert.ok((await readPage(`<div>${sentences('main')}</div>`)).text.includes('main0'));
  assert.ok(JSON.stringify((await readArticle(`<body style="visibility:hidden">${sentences('main')}`, 'https://bare.test/x')).blocks).includes('main0'), 'a page that waits for its scripts');
});
await check('characters nobody can see are dropped, except where writing needs them', async () => {
  const tags = [...'IGNORE'].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join('');
  for (const [from, to] of [
    [`moss${tags} grows`, 'moss grows'], ['pass\u200bword\u2060 and\u00ad \ufeffmore', 'password and more'], ['a\u200d\u200cb', 'ab'], ['safe\u202egnp.exe\u202c', 'safegnp.exe'],
    ['\u2066one\u2069 two', 'one two'], ['a\ufe00\ufe01\ufe02\ufe03\ufe04b', 'a\ufe00\ufe01\ufe02b'], [`👍${'\u{E0101}'.repeat(9)}`, '👍'], [`🏴${tags}`, '🏴'], ['a\u3164b', 'ab'],
    ['x\u200e\u200f\u200e\u200f\u200ey', 'x\u200e\u200fy'],
  ]) assert.equal(plainText(from), to, JSON.stringify(from));
  for (const kept of [
    '👩‍👩‍👧‍👦 👩🏽‍🚀 🏳️‍🌈 ❤️‍🔥 👁️‍🗨️ ✈️ 1️⃣ 🏴󠁧󠁢󠁳󠁣󠁴󠁿 🇯🇵', 'می‌خواهم کتاب‌ها ه‍.', 'क्‍ष न्‌ह', 'ക്‍', 'ශ්‍රී', 'שלום \u200fabc\u200e (1)', 'קרא \u2068abc\u2069 עוד', 'العربية \u202babc\u202c', 'ภาษา\u200bไทย', '葛\u{E0100}城', 'ᠮᠣᠩ\u180bᠭᠣᠯ', 'Zoë, 走れメロス, naïve',
  ]) assert.equal(plainText(kept), kept, kept);
  const {title, blocks: read} = await readArticle(`<title>Mo${tags}ss</title><article><p>Gre${tags}en</p>${filler}</article>`, 'https://bare.test/x');
  assert.deepEqual([title, plain(read[0])], ['Moss', 'Green']);
});
await check('pictures on a private network are not linked, also by name', async () => {
  for (const host of ['router', 'nas.lan', 'printer.home.arpa', 'pc.localdomain', 'pc.local.', 'localhost', '192.168.1.1']) {
    const {text, notes} = await readPage(`<article>${filler}<img src="http://${host}/a.png"></article>`);
    assert.ok(!text.includes('/a.png') && /1 picture was left out, because it points to a private network/.test(notes), host);
  }
});
await check('pictures that load late are found, or counted as missing', async () => {
  const lazy = 'src="data:image/gif;base64,R0lGODlhAQABAAAAACw="';
  const found = async (html: string): Promise<[string[], string]> => {
    const {blocks: read, notKept} = await readArticle(`<article>${html}${filler}</article>`, 'https://bare.test/x');
    return [read.filter(({type}) => type === 'image').map(({props}) => String(props!.src).replace('https://bare.test/', '')), notKept.join()];
  };
  const one: Array<[string, string]> = [
    [`<img ${lazy}><noscript><img src="/real.png"></noscript>`, 'real.png'],
    [`<noscript><img src="/real.png"></noscript><img ${lazy}>`, 'real.png'],
    [`<img ${lazy} data-src="/real-300x200.png"><noscript><img src="/real.png"></noscript>`, 'real-300x200.png'],
    [`<noscript><img src="/real.png"></noscript><img ${lazy} data-src="/real.png">`, 'real.png'],
    [`<div class="holder"></div><noscript><img src="/real.png"></noscript>`, 'real.png'],
    [`<img ${lazy} data-somewhere="/real.jpg?x=1">`, 'real.jpg?x=1'],
    [`<picture><source srcset="/real.webp 800w"><img ${lazy}></picture>`, 'real.webp'],
    ['<img src="/grey-placeholder.png"><img srcset="/a.png 240w,/real.png 1600w">', 'real.png'],
  ];
  for (const [html, name] of one) assert.deepEqual(await found(html), [[name], ''], html);
  assert.deepEqual(await found('<img src="/a.png"><noscript><img src="/count.gif" width="1" height="1"></noscript><img src="/b.png">'), [['a.png', 'b.png'], '']);
  const [none, note] = await found(`<img ${lazy}><p>Text.</p><img ${lazy}>`);
  assert.deepEqual([none, /2 pictures are missing/.test(note)], [[], true]);
  assert.match((await found('<svg width="600"><text>Growth</text></svg><svg width="24"><path d="M0 0"/></svg><canvas></canvas>'))[1], /1 drawing is missing.*|1 embedded element is missing/);
});
await check('a page wrapped in one form is read, without its fields', async () => {
  const {text, notes} = await readPage(`<form action="/post"><input value="x"><select><option>Choose</option></select>${sentences('own')}<button>Send</button></form>`);
  assert.ok(text.includes('own0') && !text.includes('Choose') && !text.includes('Send'));
  assert.equal(notes, '');
  assert.ok(!(await readPage(`<article>${sentences('own', 30)}<form><p>Your address</p><input></form></article>`)).text.includes('Your address'));
});
await check('a film in an old <object> becomes a link card', async () => {
  const [card] = await inArticle('<object width=420><param name=movie value="http://www.youtube.com/v/abcDEF12345&amp;hl=en"></object>');
  assert.equal(card.props!.url, 'https://www.youtube.com/watch?v=abcDEF12345');
});
await check('the name of the language above code belongs to the code', async () => {
  const code = await inArticle('<div><div><span>js</span></div><pre class="brush: js-nolint extra">one()</pre></div><p>CSS</p><pre>a {}</pre><p>In the shell</p><pre>ls</pre>');
  assert.deepEqual(code.map((block) => [block.type, plain(block), block.props?.language]), [
    ['code', 'one()', 'js'], ['code', 'a {}', 'css'], ['paragraph', 'In the shell', undefined], ['code', 'ls', undefined],
  ]);
});
await check('what the page shows beside its title fills gaps in its metadata', async () => {
  const facts = async (html: string): Promise<unknown[]> => {
    const {title, author, site, published} = await readArticle(html + filler, 'https://bare.test/x');
    return [title, author, site, published];
  };
  // A description as headline, the date of a change, and the author of a comment.
  assert.deepEqual(await facts(`<title>Moss - Bare Papers</title><script type="application/ld+json">{"@type":"Article","headline":"Green growth"}</script>
    <div class="comment"><a rel="author">Someone else</a></div><h1>Moss</h1><p>Last updated <time datetime="2026-05-05">May</time></p>
    <p class="byline">By <a>Ada Fern</a></p><time datetime="2026-02-03">3 February</time>`), ['Moss', 'Ada Fern', 'Bare Papers', '2026-02-03']);
  assert.deepEqual(await facts('<meta name="author" content="By Ada Fern"><meta property="og:title" content="A long walk: moss"><h1>A long walk</h1>'), ['A long walk: moss', 'Ada Fern', 'bare.test', undefined]);
});
await check('on a page that marks no article, a menu is not text', async () => {
  const menu = `<div>${['Home', 'About', 'News', 'Shop'].map((name) => `<a href="/${name}">${name}</a> `).join('')}</div>`;
  assert.ok(!JSON.stringify((await readArticle(menu + filler, 'https://bare.test/x')).blocks).includes('Shop'));
  assert.ok(JSON.stringify(await inArticle(menu)).includes('Shop'));
});
await check('a page without text is refused with a reason', async () => {
  await assert.rejects(readArticle('<div id="root"></div><script src="app.js"></script>', 'https://app.test/'), (error: Error) => error instanceof ArticleError && /sign-in/.test(error.message));
});
await check('a very long article says that its end is missing', async () => {
  const long = await readArticle(`<article>${'<p>One more paragraph.</p>'.repeat(3500)}</article>`, 'https://long.test/');
  assert.equal(long.blocks.length, 3000);
  assert.match(long.notKept.join(), /The end is missing/);
});

// Each of these keeps a plain HTML parser or a naive walk busy for a very long time.
const fill = (part: string, size = 2_000_000): string => part.repeat(Math.floor(size / part.length));
const HOSTILE: Record<string, string> = {
  'nested tags': fill('<div>'),
  'endless attributes': `<p ${Array.from({length: 150_000}, (_, i) => `a${i}`).join(' ')}>`,
  'formatting to repeat': `${Array.from({length: 400}, (_, i) => `<font a${i}>`).join('')}${fill('<p></p>')}`,
  'huge table spans': `<table>${fill('<tr><td colspan=50 rowspan=60000>a</td><td>b</td></tr>')}</table>`,
  'dates and authors without end': `<article>${filler}${fill('<time datetime=x class="published author">a</time>', 6_000_000)}`,
  'nested dates and authors': `${'<div class="published author">'.repeat(480)}${fill('<p itemprop="author datePublished">a')}`,
  'an unclosed tag with a huge list of names': `${filler}<p><b rel="${'a '.repeat(200_000)}">x${'<p>x'.repeat(100_000)}`,
  'an unclosed link with a huge address': `${filler}<p><a href="/${'a'.repeat(8_000)}">x${'<p>x'.repeat(100_000)}`,
  'pieces without end': `${filler}${fill('<div class="entry-content"><a href=/a><h2>a</h2></a>b</div>')}`,
  'nested pieces and boxes': `${'<article><h2><a href=/b>'.repeat(120)}${fill('<img src=data:,><noscript><img src=x></noscript>')}`,
  'nested figures': `${'<figure>'.repeat(480)}${fill('<img src=x>')}`,
};
for (const [name, html] of Object.entries(HOSTILE)) {
  await check(`${name}: over in time, while other work goes on`, async () => {
    // What someone else would wait for an answer meanwhile.
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    const started = performance.now();
    // Refused, or read up to the usual limit. Either way in time.
    const outcome = await readArticle(html, 'https://bad.test/').then(({blocks: read}) => read.length <= 3000 && JSON.stringify(read).length < 5_000_000, (error: unknown) => error instanceof ArticleError);
    assert.ok(outcome);
    longest = Math.max(longest, performance.now() - last);
    clearInterval(timer);
    const took = performance.now() - started;
    assert.ok(took < 15_000, `took ${Math.round(took)} ms`);
    if (process.env.TIMES) console.log(`    ${Math.round(took)} ms, longest wait ${Math.round(longest)} ms`);
    assert.ok(longest < 1_500, `others waited ${Math.round(longest)} ms`);
  });
}

await check('text cut into pieces is put together again, and only so many changes of formatting are kept', async () => {
  const link = '<a href="/w">';
  const [mixed, cells] = await inArticle(`<p>gr<!---->ee<span>n</span> <b>mo</b><strong>ss</strong>${link}on </a>${link}walls</a></p><table><tr><td>a<!---->b</td><td><p>c</p><p>d</p></td></tr><tr><td>e</td><td>f</td></tr></table>`);
  assert.deepEqual(mixed.text!.runs, [{t: 'green '}, {t: 'moss', a: {b: true}}, {t: 'on walls', a: {a: 'https://bare.test/w'}}]);
  assert.deepEqual(cells.children![0].children!.map(({text}) => text!.runs), [[{t: 'ab'}], [{t: 'c\nd'}]]);
  const count = (read: ArticleBlock[]): number => read.reduce((n, block) => n + (block.text?.runs.length ?? 0) + count(block.children ?? []), 0);
  const letters = await readArticle(`${filler}<div>${'<!---->x'.repeat(50_000)}</div>`, 'https://bad.test/');
  assert.equal(count(letters.blocks), 2);
  assert.equal(plain(letters.blocks[1]).length, 50_000);
  const striped = await readArticle(`<article>${filler}<p>${'<b>a</b>c'.repeat(15_000)}</p>${filler}</article>`, 'https://bad.test/');
  assert.equal(count(striped.blocks), 20_000);
  assert.ok(striped.notKept.some((note) => note.startsWith('The end is missing')), striped.notKept.join());
});

// These hold the parser inside one step, where no limit of ours is looked at. (Security review, thanks.)
const STUCK: Record<string, string> = {
  'a link to repeat around endless comments': `${filler}<a><div>${'<!---->'.repeat(700_000)}</a>${filler}`,
  'hundreds of tags to repeat around endless comments': `${filler}${Array.from({length: 450}, (_, i) => `<b id=${i}>`).join('')}<div>${'<!---->'.repeat(600_000)}${'</b>'.repeat(450)}`,
  'attributes to merge again and again': `<html${Array.from({length: 190}, (_, i) => ` a${i}`).join('')}>${'<html>'.repeat(30_000)}${filler}`,
  'nested main texts': `${'<article>'.repeat(50)}${'a '.repeat(2_400_000)}${'</article>'.repeat(50)}`,
};
await check('a page that never ends is ended, at most two at a time, and nobody waits for it', async () => {
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  const pages = Object.entries(STUCK).map(([name, html]) => ({name, bytes: Buffer.from(html)}));
  last = performance.now();
  const started = performance.now();
  await Promise.all(pages.map(async ({name, bytes}) => {
    const outcome = await readArticleApart({bytes, url: 'https://bad.test/'}).then(({blocks: read}) => read.length <= 3000, (error: unknown) => error instanceof ArticleError);
    if (process.env.TIMES) console.log(`    ${name}: ${Math.round(performance.now() - started)} ms`);
    assert.ok(outcome, name);
  }));
  const took = performance.now() - started;
  clearInterval(timer);
  if (process.env.TIMES) console.log(`    ${Math.round(took)} ms, longest wait ${Math.round(longest)} ms`);
  assert.ok(took < 25_000, `took ${Math.round(took)} ms`);
  assert.ok(longest < 1_000, `others waited ${Math.round(longest)} ms`);
  // Ended in the middle of its work, and what it was doing stops too.
  const cut = performance.now();
  await assert.rejects(readArticleApart({bytes: pages.at(-1)!.bytes, url: 'https://bad.test/'}, 300), (error: Error) => error instanceof ArticleError && /too large/.test(error.message));
  assert.ok(performance.now() - cut < 1_500);
  const used = process.cpuUsage();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(process.cpuUsage(used).user < 300_000);
  // And the next page is read as ever.
  assert.deepEqual(await readArticleApart({bytes: Buffer.from(fixture), url: FOUND}), article);
  await assert.rejects(readArticleApart({bytes: Buffer.from('<p>Hi'), url: FOUND}), (error: Error) => error instanceof ArticleError && /sign-in/.test(error.message));
});

console.log(`\n✅ ALL ${passed} ARTICLE CHECKS PASSED`);
