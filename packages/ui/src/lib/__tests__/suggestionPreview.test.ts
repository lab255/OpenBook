import {describe, expect, it, vi} from 'vitest';
import {SUGGESTION_SCOPE, type AgentProposal, type DataClient, type StoredDatabase, type StoredPage, type StoredSuggestion} from '@book.dev/sdk';
import {createDoc, decodeSnapshot, docToJSON, encodeSnapshot, type BlockDocSnapshot, type NewBlock} from '@/blockeditor/model';
import {t} from '@/i18n';
import {applyProposal, suggestionToProposal} from '../aiBridge';
import {previewRound, previewSuggestion, suggestionLabel, type SuggestionPreview} from '../suggestionPreview';

type Kind = AgentProposal['kind'];

const cell = (col: string, text: string): NewBlock => ({id: `${col}-${text}`, type: 'cell', text, props: {col}});
const row = (id: string, ord: string, cells: NewBlock[]): NewBlock => ({id, type: 'row', props: {ord}, children: cells});
const BLOCKS: NewBlock[] = [
  {id: 'intro', type: 'paragraph', text: 'Water the roses'},
  {id: 'list', type: 'list', props: {kind: 'bullet'}, text: 'Prune'},
  {id: 'table', type: 'table', props: {'col:c1': 'a', 'col:c2': 'b'}, children: [
    row('r1', 'a', [cell('c1', 'Month'), cell('c2', 'Height')]), row('r2', 'b', [cell('c1', 'April'), cell('c2', '2 mm')]),
  ]},
  {id: 'slider', type: 'slider', props: {name: 'water', value: 4, min: 0, max: 9}},
];
const STATUS = {id: 'status', name: 'Status', type: 'select' as const, options: [{id: 'o1', label: 'Seed', color: 'gray'}, {id: 'o2', label: 'Bloom', color: 'green'}]};
const SHELF = '11111111-aaaa-4aaa-8aaa-111111111111';
const NOTE = {id: 'note', name: 'Note', type: 'text' as const};
const schema = {properties: [STATUS], views: []};

const WRITES = ['updateRow', 'savePage', 'applyPageUpdate', 'createDatabase', 'updateDatabase', 'deletePage', 'setPageProperties', 'setPageVisibility', 'movePage'] as const;
/** Two pages that each host a database with a row, and nothing is open in an editor. */
function library() {
  const pages: Record<string, Partial<StoredPage>> = {
    here: {name: 'Garden', parentId: null, properties: {sys_icon: '🌱'}},
    there: {name: 'Kitchen', parentId: null, properties: {}},
    row: {name: 'Rose', databaseId: 'db', properties: {status: 'o1'}},
    'there-row': {name: 'Bread', databaseId: 'there-db', properties: {}},
    inside: {name: 'Cuttings', parentId: 'row'},
    [SHELF]: {name: 'Shelf', parentId: 'there'},
  };
  for (const [id, page] of Object.entries(pages)) Object.assign(page, {id, rev: 1, data: {blockdoc: encodeSnapshot(createDoc(BLOCKS))}});
  const databases: Record<string, Partial<StoredDatabase>> = {
    db: {id: 'db', pageId: 'here', name: 'Plants', schema}, 'there-db': {id: 'there-db', pageId: 'there', name: 'Recipes', schema},
  };
  const client = {
    getPage: async (id: string) => pages[id] ?? null, getDatabase: async (id: string) => databases[id] ?? null,
    listPages: async () => Object.values(pages).filter((page) => !page.databaseId),
    listRows: async (id: string) => Object.values(pages).filter((page) => page.databaseId === id),
    ...Object.fromEntries(WRITES.map((name) => [name, vi.fn(async (input: object) => (name === 'applyPageUpdate' ? false : {...input}))])),
  } as unknown as DataClient;
  return client;
}

const look = (client: DataClient, s: StoredSuggestion): Promise<SuggestionPreview> => previewSuggestion(previewRound(client, t), s, t);

const said = {before: 'teh', after: 'the', summary: 'Fix a typo'};
const file = (applyKind: Kind, payload: Record<string, unknown>, words: {before?: string; after?: string} = {}): StoredSuggestion => ({
  id: 's', pageId: applyKind === 'show_row' ? 'row' : 'here', authorKind: 'human', authorName: 'Someone', kind: 'replace-text', target: {}, status: 'open', createdAt: '', updatedAt: '',
  before: said.before, after: said.after, ...words, payload: {...payload, applyKind, summary: said.summary},
});

interface Case {
  payload: Record<string, unknown>;
  /** What the card names it as doing, and what it lists. */
  what: string;
  lines: string[];
  /** The same, aimed at what belongs to another page. */
  elsewhere: Record<string, unknown>;
  words?: {before?: string; after?: string};
}
const there = {pageId: 'there'};
const onTable = (payload: Record<string, unknown>, ...lines: string[]): Case => ({payload: {tableId: 'table', ...payload}, what: 'Change a table in “Garden”', lines, elsewhere: there});
const thereRow = {databaseId: 'there-db', rowId: 'there-row'};

/** What the card says for every kind there is: a new one needs its own line. */
const CASES: Record<Kind, Case> = {
  update_block: {payload: {blockId: 'intro', text: {runs: [{t: 'Water the '}, {t: 'tulips', a: {a: 'https://tulips.example'}}]}}, what: 'Change text in “Garden”',
    lines: ['- Water the roses', '+ Water the tulips (https://tulips.example)'], elsewhere: there},
  append_blocks: {payload: {blocks: [{type: 'heading', text: 'Summer', props: {level: 2}}, {type: 'todo', text: 'Mulch'}]}, what: 'Add to “Garden”',
    lines: ['+ Heading 2: Summer', '+ To-do: Mulch'], elsewhere: there},
  insert_blocks: {payload: {afterId: 'intro', blocks: [{type: 'paragraph', text: 'Then rest'}]}, what: 'Add to “Garden”', lines: ['+ Then rest'], elsewhere: there},
  move_block: {payload: {blockId: 'list', index: 0}, what: 'Move something within “Garden”',
    lines: ['- “Prune” after “Water the roses”', '+ “Prune” at the start'], elsewhere: there},
  delete_block: {payload: {blockId: 'table'}, what: 'Remove from “Garden”', lines: ['- Table', '- Month | Height', '- April | 2 mm'], elsewhere: there},
  set_block_props: {payload: {blockId: 'intro', type: 'heading', props: {level: 1}}, what: 'Change a block in “Garden”',
    lines: ['- Water the roses', '+ Heading 1: Water the roses'], elsewhere: there},
  set_kit_value: {payload: {name: 'water', value: 9}, what: 'Change a block in “Garden”',
    lines: ['- Slider (name: water, value: 4, min: 0, max: 9)', '+ Slider (name: water, value: 9, min: 0, max: 9)'], elsewhere: there},
  table_insert_row: onTable({rowIndex: 1}, '+ – | –'),
  table_delete_row: onTable({rowIndex: 1, rowId: 'r2'}, '- April | 2 mm'),
  table_duplicate_row: onTable({rowIndex: 1}, '+ April | 2 mm'),
  table_insert_column: onTable({colIndex: 1}, '- Month | Height', '+ Month | – | Height', '- April | 2 mm', '+ April | – | 2 mm'),
  table_delete_column: onTable({colIndex: 1}, '- Month | Height', '+ Month', '- April | 2 mm', '+ April'),
  table_move_row: onTable({rowIndex: 1, rowId: 'r2', toIndex: 0}, '- “April | 2 mm” after “Month | Height”', '+ “April | 2 mm” at the start'),
  table_move_column: onTable({colIndex: 1, toIndex: 0}, '- Month | Height', '+ Height | Month', '- April | 2 mm', '+ 2 mm | April'),
  table_set_cell: onTable({rowIndex: 1, colIndex: 1, text: '9 mm'}, '- April | 2 mm', '+ April | 9 mm'),
  table_set_row_color: onTable({rowIndex: 1, color: 'green'}, '- April | 2 mm', '+ April | 2 mm (Background: green)'),
  table_set_column_color: onTable({colIndex: 0, color: 'green'}, '- Table', '+ Table (Month: green)'),
  table_set_column_width: onTable({colIndex: 0, width: 200}, '- Table', '+ Table (Month: 200)'),
  set_page_theme: {payload: {theme: {themeId: 'forest'}, coverGradientId: 'dawn'}, what: 'Change how “Garden” looks',
    lines: ['- Accent color: –', '+ Accent color: forest', '- Cover: –', '+ Cover: Dawn'], elsewhere: there},
  set_page_appearance: {payload: {properties: {sys_icon: '🌻'}}, what: 'Change how “Garden” looks', lines: ['- Icon: 🌱', '+ Icon: 🌻'], elsewhere: there},
  set_page_properties: {payload: {properties: {sys_owner: 'Ada', other: 7}}, what: 'Change the details of “Garden”',
    lines: ['- Owner: –', '+ Owner: Ada', '- other: –', '+ other: 7'], elsewhere: there},
  move_page: {payload: {move: {parentId: 'there'}}, what: 'Move “Garden” into “Kitchen”', lines: [], elsewhere: there},
  show_row: {payload: {}, what: 'Make this row visible to everyone who can see its database.', lines: [], elsewhere: {pageId: 'there-row'}},
  update_database: {payload: {databaseId: 'db', patch: {name: 'Flowers'}}, what: 'Rename the database “Plants” to “Flowers”', lines: [], elsewhere: {databaseId: 'there-db'}},
  create_property: {payload: {databaseId: 'db', patch: {schema: {...schema, properties: [STATUS, NOTE]}}}, words: {before: '', after: JSON.stringify(NOTE)},
    what: 'Add the column “Note” to “Plants”', lines: ['+ Note (Text)'], elsewhere: {databaseId: 'there-db'}},
  update_property: {payload: {databaseId: 'db', patch: {schema}}, words: {before: JSON.stringify(STATUS), after: JSON.stringify({...STATUS, name: 'Stage', options: [STATUS.options[1]]})},
    what: 'Change the column “Status” in “Plants”', lines: ['- Name: Status', '+ Name: Stage', '- Options: Seed, Bloom', '+ Options: Bloom', '- Removes the option “Seed” (in 1 row)'], elsewhere: {databaseId: 'there-db'}},
  set_db_cell: {payload: {databaseId: 'db', rowId: 'row', propertyId: 'status', value: 'o2'}, what: 'Change the row “Rose” in “Plants”',
    lines: ['- Status: Seed', '+ Status: Bloom'], elsewhere: thereRow},
  update_row: {payload: {databaseId: 'db', rowId: 'row', patch: {name: 'Tulip', properties: {status: null}}}, what: 'Change the row “Rose” in “Plants”',
    lines: ['- Name: Rose', '+ Name: Tulip', '- Status: Seed', '+ Status: –'], elsewhere: thereRow},
  delete_row: {payload: {databaseId: 'db', rowId: 'row'}, what: 'Move the row “Rose” in “Plants” to the trash, with its subpage', lines: [], elsewhere: thereRow},
  create_database: {payload: {parentId: 'here', title: 'Tools', schema}, what: 'Create the database “Tools” in “Garden”', lines: ['+ Status (Select, Options: Seed, Bloom)'], elsewhere: {parentId: 'there'}},
};

/** The marks that keep a name's direction to itself. */
const bare = (text: string): string => text.replace(/[\u2068\u2069]/g, '');

describe('what a suggestion says it does', () => {
  it('has a case for every kind', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(SUGGESTION_SCOPE).sort());
  });

  it.each(Object.entries(CASES) as Array<[Kind, Case]>)('%s', async (kind, {payload, what, lines, words}) => {
    const s = file(kind, payload, words);
    const preview = await look(library(), s);
    if (preview.state !== 'ready') throw new Error(JSON.stringify(preview));
    expect({what: bare(preview.what), lines: preview.lines.map(({sign, text}) => `${sign} ${text}`)}).toEqual({what, lines});
    expect(JSON.stringify(preview)).not.toMatch(/teh|"the"|Fix a typo/);
    expect(preview.loses === true).toBe(kind === 'delete_row' || kind === 'update_property');
    expect(suggestionLabel(s)).toBeTruthy();
  });

  it.each([
    [{names: ['ann@example.com'], more: 0}, ', including ann@example.com.'],
    [{names: ['ann@example.com', 'bo@example.com', 'cy@example.com', 'di@example.com'], more: 2}, ', including ann@example.com, bo@example.com, cy@example.com and 3 more.'],
    [{names: [], more: 1}, ', including 1 person the pages above it are shared with.'],
    [{names: [], more: 4}, ', including 4 people the pages above it are shared with.'],
    [undefined, '.'],
  ])('says who else sees a row that is shown: %o', async (wouldReach, end) => {
    const preview = await look({...library(), getPageSharing: async () => ({wouldReach})} as unknown as DataClient, file('show_row', {}));
    expect(preview.state === 'ready' && bare(preview.what)).toBe(`Make this row visible to everyone who can see its database${end}`);
  });

  it.each(Object.entries(CASES) as Array<[Kind, Case]>)('%s is refused for another page', async (kind, {payload, elsewhere, words}) => {
    const client = library();
    const s = file(kind, {...payload, ...elsewhere}, words);
    expect(await look(client, s)).toEqual({state: 'elsewhere'});
    await expect(applyProposal(client, suggestionToProposal(s))).rejects.toThrow('isn’t on this page');
    for (const write of WRITES) expect(client[write], write).not.toHaveBeenCalled();
  });

  it('says so when nothing is left to change', async () => {
    const gone: Array<[Kind, Record<string, unknown>]> = [
      ['update_block', {blockId: 'not-there', text: 'x'}], ['delete_block', {blockId: 'not-there'}], ['table_delete_row', {tableId: 'not-there', rowIndex: 0}],
      ['update_block', {blockId: 'intro', text: 'Water the roses'}], ['set_db_cell', {databaseId: 'db', rowId: 'row', propertyId: 'status', value: 'o1'}],
      ['update_database', {databaseId: 'db', patch: {name: 'Plants'}}], ['move_page', {move: {parentId: 'gone'}}],
    ];
    for (const [kind, payload] of gone) expect((await look(library(), file(kind, payload))).state, kind).toBe('nothing');
  });

  it('says so when it is the look of the text that changes', async () => {
    const preview = await look(library(), file('update_block', {blockId: 'intro', text: {runs: [{t: 'Water the roses', a: {b: true}}]}}));
    expect(preview).toMatchObject({state: 'ready', lines: [{sign: '+', text: 'Water the roses (Formatting changed)'}]});
  });

  /** What the card lists for a change to one of these blocks. */
  const listed = async (block: NewBlock, kind: Kind, payload: Record<string, unknown>): Promise<string[]> => {
    const client = library();
    const page = (await client.getPage('here'))!;
    page.data = {...page.data, blockdoc: encodeSnapshot(createDoc([{id: 'b', ...block}, {id: 'last', type: 'paragraph', text: 'The end'}]))};
    const preview = await look(client, file(kind, payload));
    return preview.state === 'ready' ? preview.lines.map(({sign, text}) => `${sign} ${text}`) : [preview.state];
  };
  const props = (values: Record<string, unknown>) => ({blockId: 'b', props: values});

  it.each<[string, NewBlock, Kind, Record<string, unknown>, string[]]>([
    ['the level of a heading', {type: 'heading', text: 'Soil', props: {level: 1}}, 'set_block_props', props({level: 3}), ['- Heading 1: Soil', '+ Heading 3: Soil']],
    ['the kind of a list', {type: 'list', text: 'Prune', props: {kind: 'bullet'}}, 'set_block_props', props({kind: 'number'}), ['- Bulleted list: Prune', '+ Numbered list: Prune']],
    ['a setting that is turned off', {type: 'dropdown', props: {name: 'bed'}}, 'set_block_props', props({freeEntry: false}), ['- Dropdown (name: bed)', '+ Dropdown (name: bed, freeEntry: false)']],
    ['what is folded', {type: 'togglelist', text: 'Tools', props: {expanded: true}}, 'set_block_props', props({expanded: false}), ['- Toggle list: Tools (expanded: true)', '+ Toggle list: Tools (expanded: false)']],
    ['an input without a value that gets “off”', {type: 'toggle', props: {name: 'dry'}}, 'set_kit_value', {name: 'dry', value: false}, ['- Toggle switch (name: dry)', '+ Toggle switch (name: dry, value: false)']],
    ['a table that stops being one', {type: 'table', props: {'col:c1': 'a'}, children: [row('r', 'a', [cell('c1', 'April')])]}, 'set_block_props', {blockId: 'b', type: 'paragraph'}, ['- April', '- Table', '+ –']],
  ])('lists %s', async (_, block, kind, payload, lines) => {
    expect(await listed(block, kind, payload)).toEqual(lines);
  });

  it('says where what is added goes', async () => {
    const where = async (kind: Kind, payload: Record<string, unknown>): Promise<string | undefined> => {
      const preview = await look(library(), file(kind, payload));
      return preview.state === 'ready' ? preview.where && bare(preview.where) : preview.state;
    };
    const blocks = [{type: 'heading', text: 'Summer', props: {level: 2}}, {type: 'paragraph', text: 'Rest'}];
    expect(await where('append_blocks', {blocks})).toBe('At the end of the page');
    expect(await where('insert_blocks', {afterId: 'list', blocks})).toBe('After “Prune”');
    expect(await where('table_insert_row', {tableId: 'table', rowIndex: 1})).toBe('After “Month | Height”');
    expect(await where('table_insert_row', {tableId: 'table', rowIndex: 0})).toBe('At the start of “Table”');
    expect(await where('delete_block', {blockId: 'list'})).toBeUndefined();
  });

  it.each([
    ['the only block', {id: 'b', type: 'paragraph', text: 'Only'}, 'delete_block', {blockId: 'b'}, ['- Only']],
    ['the last row of the only table', {id: 'b', type: 'table', props: {'col:c1': 'a'}, children: [row('r1', 'a', [cell('c1', 'Month')])]}, 'table_delete_row', {tableId: 'b', rowIndex: 0, rowId: 'r1'}, ['- Table', '- Month']],
  ] as Array<[string, NewBlock, Kind, Record<string, unknown>, string[]]>)('does not say that removing %s adds something', async (_name, block, kind, payload, lines) => {
    const client = library();
    const page = (await client.getPage('here'))!;
    page.data = {...page.data, blockdoc: encodeSnapshot(createDoc([block]))};
    const preview = await look(client, file(kind, payload));
    if (preview.state !== 'ready') throw new Error(preview.state);
    expect(preview.where).toBeUndefined();
    expect(preview.lines.map(({sign, text}) => `${sign} ${text}`)).toEqual(lines);
  });

  it('tells of a table’s header only when that changes', async () => {
    const table: NewBlock = {type: 'table', props: {header: true, 'col:c1': 'a'}, children: [row('r1', 'a', [cell('c1', 'Month')])]};
    expect(await listed(table, 'delete_block', {blockId: 'b'})).toEqual(['- Table', '- Month']);
    expect(await listed(table, 'set_block_props', props({header: false}))).toEqual(['- Table (header: true)', '+ Table (header: false)']);
  });

  it('calls a page that is mentioned a page, by its own name', async () => {
    expect(await listed({type: 'paragraph', text: [{t: 'See '}, {t: 'Tools', a: {m: SHELF}}]}, 'delete_block', {blockId: 'b'})).toEqual(['- See Shelf (page)']);
    expect(await listed({type: 'paragraph', text: 'See'}, 'append_blocks', {blocks: [{type: 'paragraph', text: [{t: 'Tools', a: {m: SHELF}}]}]})).toEqual(['+ Shelf (page)']);
  });

  const column = (options: object[], more: object = {}): StoredSuggestion =>
    file('update_property', {databaseId: 'db', patch: {schema}}, {before: JSON.stringify(STATUS), after: JSON.stringify({...STATUS, ...more, options})});
  const written = (client: DataClient) => (vi.mocked(client.updateDatabase).mock.calls[0][1].schema!.properties[0]);

  it('keeps the ids of options that keep their labels, so rows keep their values', async () => {
    const client = library();
    const s = column([{id: 'n1', label: 'Seed', color: 'gray'}, {id: 'n2', label: 'Bloom', color: 'green'}, {id: 'n3', label: 'Wilt', color: 'red'}]);
    expect(await look(client, s)).toMatchObject({state: 'ready', lines: [{text: 'Options: Seed, Bloom'}, {text: 'Options: Seed, Bloom, Wilt'}]});
    await applyProposal(client, suggestionToProposal(s));
    expect(written(client).options!.map(({id}) => id)).toEqual(['o1', 'o2', 'n3']);
  });

  it('says it when an option changes its label or its colour, with whatever else changes', async () => {
    const client = library();
    const preview = await look(client, column([{id: 'o1', label: 'Bloom', color: 'gray'}, {id: 'o2', label: 'Seed', color: 'red'}], {name: 'Stage'}));
    if (preview.state !== 'ready') throw new Error(preview.state);
    expect(preview.lines.map(({sign, text}) => `${sign} ${text}`)).toEqual(['- Name: Status', '+ Name: Stage', '- Options: Seed, Bloom', '+ Options: Bloom, Seed',
      '+ The option “Seed” becomes “Bloom”', '+ The option “Bloom” becomes “Seed”', '- Colour of “Seed”: Green', '+ Colour of “Seed”: Red']);
  });

  it('makes a new database of the columns it lists, and nothing else', async () => {
    const client = library();
    const more = {autoExpiry: {enabled: true, days: 1, basis: 'created'}, templates: [{id: 't', name: 'T'}], propertyGroups: [{id: 'g', name: 'G'}], views: [{id: 'v', name: 'Mine', type: 'board'}]};
    await applyProposal(client, suggestionToProposal(file('create_database', {parentId: 'here', title: 'Tools', schema: {...more, properties: [{...NOTE, groupId: 'g'}]}})));
    const made = JSON.parse(JSON.stringify(vi.mocked(client.createDatabase).mock.calls[0][0].schema));
    expect(made).toEqual({properties: [NOTE], views: [{id: expect.any(String), name: 'Table', type: 'table', filters: [], sorts: []}]});
  });

  it('reads the page once for all the cards beside it', async () => {
    const client = library();
    const getPage = vi.spyOn(client, 'getPage');
    const round = previewRound(client, t);
    for (const text of ['a', 'b', 'c']) expect((await previewSuggestion(round, file('update_block', {blockId: 'intro', text}), t)).state).toBe('ready');
    expect(getPage).toHaveBeenCalledTimes(1);
  });

  it('keeps a small change in a long text in view', async () => {
    const client = library();
    const page = (await client.getPage('here'))!;
    const long = `${'one two three '.repeat(100)}roses ${'four five six '.repeat(100)}`;
    page.data = {...page.data, blockdoc: encodeSnapshot(createDoc([{id: 'long', type: 'paragraph', text: long}]))};
    const preview = await look(client, file('update_block', {blockId: 'long', text: long.replace('roses', 'tulips')}));
    if (preview.state !== 'ready') throw new Error(preview.state);
    expect(preview.lines[0].text).toMatch(/^….* roses .*…$/);
    expect(preview.lines[1].text).toMatch(/^….* tulips .*…$/);
    expect(preview.lines[1].text.length).toBeLessThan(200);
  });

  it('leaves the page alone', async () => {
    const client = library();
    const before = JSON.stringify(await client.getPage('here'));
    await look(client, file('delete_block', {blockId: 'table'}));
    expect(JSON.stringify(await client.getPage('here'))).toBe(before);
    const {blockdoc} = (await client.getPage('here'))!.data as {blockdoc: BlockDocSnapshot};
    expect(docToJSON(decodeSnapshot(blockdoc))).toHaveLength(BLOCKS.length);
  });
});
