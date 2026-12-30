# @book.dev/mcp

An [MCP](https://modelcontextprotocol.io) server that lets any MCP client — Claude Desktop, Claude Code, or your own agent — read and write an OpenBook workspace.

It speaks stdio and talks to a running OpenBook server over the same `@book.dev/sdk` HTTP contract the apps use, so it works against the desktop app's embedded server, a `pnpm dev` instance, or a headless deployment. No AI engine is required: `search_notes` falls back to keyword (BM25) ranking and upgrades to semantic ranking when the server has a model configured.

## Tools

| Tool | What it does |
| --- | --- |
| `list_pages` | List workspace pages (id + title), most recently updated first, with their parent. `database` marks a page that hosts one; its id is the `databasePageId` of the database tools. |
| `read_page` | Read one page's title, properties and text. A long page comes in parts of up to 20,000 characters (`maxChars` changes that, up to 50,000). The last line then says how much there is and which `offset` and `revision` continue it, so nothing is left out unsaid. If the page was changed in between, the answer says so instead of giving a part that doesn't fit. |
| `search_notes` | Ranked search with snippets over every page's content. |
| `create_page` | Create a page from a title and plain-text body, at the top level or under the page `parentId` names. |
| `set_page_appearance` | Set validated icon, cover, theme, and full-width page appearance. |
| `move_page` | Reparent and reorder a page without allowing tree cycles. |
| `get_page_properties` | Read a page's structured metadata properties. |
| `set_page_properties` | Set validated writable page metadata properties. |
| `create_artifact_page` | BUILD an interactive page from kit blocks — named inputs (steppers, sliders, radios, checklists, toggles) feeding live charts, status lights, and formulas. The MCP-native way to make the calculators/dashboards an AI would otherwise hand-code. |
| `save_web_page` | Save an article from its web address as a page, or as a row of a database (`databasePageId`). Its main text becomes native blocks, with author, site, dates and address on top. See [Saving web pages](#saving-web-pages). |
| `upload_asset` | Upload a raster image (or inert binary for `htmlArtifact`) and return its `assetId`. Works in every mode. In Suggest the file waits until a suggestion that shows it is accepted, and the result says so (`held`). An older server can't keep a file for review, so there the tool needs **Direct**. |
| `append_to_page` | Append plain paragraphs to an existing page. |
| `inspect_page_structure` | Show a page's block TREE — ids, types, short text, props — including nested blocks. Read this before editing blocks. |
| `list_block_types` | Return every block type with a one-line description and strict JSON prop schema. |
| `get_kit_values` | Read the current named values published by interactive kit inputs. |
| `append_blocks` | Append typed blocks to a block-editor page. Blocks **nest**: a container carries its contents in `children`, so one call builds a whole table (`table → row → cell`) or a two-column layout (`columns → column`). Capped at 8 levels / 400 blocks per call. |
| `insert_blocks` | Insert recursive blocks at a precise root/container `index` or after a sibling id. The destination must accept children; insertion into `table` / `row` / `cell` is refused in favour of `table_*` tools. Uses the same 8-level / 400-block caps as `append_blocks`. |
| `move_block` | Reorder or reparent a block by destination `index` or sibling id. Refuses unknown ids, cycles, invalid containers, and every move into/out of/within `table` / `row` / `cell` (use `table_*` tools). |
| `update_block` | Replace one block's text (by id). |
| `update_block_props` | Shallow-merge one block's props (heading level, todo checked, callout variant, code language, image alt, a kit input's value/min/max). A `null` value **removes** that prop. Works on nested blocks. |
| `delete_block` | Remove one block and everything inside it, at any depth — including a table `row` or `cell`. |
| `inspect_table` | Show a table in **render order** — size, header flag, column ids, and every row/cell id with its text. Read this before any `table_*` call: the indices it prints are the coordinates those tools take, and the ids it prints are what they address. |
| `table_insert_row` / `table_delete_row` / `table_duplicate_row` | Row structure. Insert takes the position the new row should occupy; it is refused at position 0 on a table with a header row (rendering is positional, so the blank row would become the header). Deleting the last row removes the whole table. |
| `table_insert_column` / `table_delete_column` | Column structure. Deleting the last column removes the whole table. |
| `table_move_row` / `table_move_column` | Reorder by rewriting one order key — cells are untouched, so concurrent edits inside the moved line merge cleanly. `toIndex` counts positions with the moved line removed. |
| `table_set_cell` | Replace one cell's text, by row+column index or by cell id. |
| `table_set_row_color` / `table_set_column_color` | Tint a row or column (a palette token, or `null` to clear). A row tint wins over a column tint. |
| `list_database_rows` | List the rows of the database hosted on a page. |
| `create_database_row` | Add a row to a hosted database: title, property values, and optionally the content of the row's own page as `blocks`. A row is a block page, so every page tool works on its id. |
| `describe_database` | Return a database's schema, first 40 row identities, and total row count. |
| `create_database` | Create a database on a new page, optionally inside `parentId` and with initial manual properties. When it needs approval, `parentId` is required: the proposal is reviewed there, and nothing is created before a human accepts it. |
| `update_database` | Rename the database hosted by a page. |
| `create_property` | Add a validated manual property to a database schema. |
| `update_property` | Rename a property and/or replace select-style options. |
| `update_row` | Update a row title and/or validated property values without changing other cells. |
| `delete_row` | Move a database row page to the recoverable trash. |
| `list_db_views` | List a database's views and their identifiers. |
| `get_db_row` | Read one database row and its properties/exports. |
| `set_db_cell` | Set one database row property. |
| `list_forms` | List readable form blocks without exposing submission keys. |
| `get_form_schema` | Read a form's field schema and settings. |
| `update_form_field` | Add, update, remove, or reorder a form field. |
| `set_form_settings` | Change a form's enabled state, label, description, or database binding. |
| `list_form_submissions` | List submissions for a form. |
| `set_kit_value` | Set a named interactive-kit input value. |
| `table_set_column_width` | Set or clear a table column's width in pixels. |

## Block prop reference

Call `list_block_types` for the machine-readable source of truth: every entry has `description` and a typed `propsSchema`. All props are optional when creating or patching a block; `null` removes a prop. Unknown keys pass through for forward compatibility. Every block also accepts `bg:string`.

| Types | Props |
| --- | --- |
| `paragraph`, `quote`, `notes`, `divider`, `columns`, `table`, `cell`, `tabs`, `meetingsummary` | No type-specific props. Text-nature blocks carry content in `text`, not props. |
| `heading` | `level:number` (1–3) |
| `list` | `kind:"bullet"\|"number"` |
| `todo` | `checked:boolean` |
| `callout` | `variant:"info"\|"warn"\|"success"` |
| `code` | `language:string`, `live:boolean`, `name:string`, `collapsed:boolean` |
| `image` | `assetId:string` or `src:string`, `alt:string`, `caption:string`, `width:string` (CSS length, e.g. `"60%"` or `"320px"`) |
| `htmlArtifact` | `assetId:string`, `title:string`, `height:number` (CSS px, 120–1200) |
| `column` | `span:number` (1–12) |
| `row` | `header:boolean` |
| `group` | `name:string`, `locked:boolean` |
| `tab` | `label:string` |
| `accordion` | `name:string`, `gated:boolean` |
| `accordionsection` | `label:string`, `collapsed:boolean` |
| `slider`, `number` | `name`, `label`, `description`: string; `value`, `min`, `max`, `step`: number; `compact`, `interactive`: boolean |
| `textfield`, `longtext` | shared input strings plus `value:string`, `placeholder:string` |
| `richtext` | shared input props, `placeholder:string`, `runs:[{t:string,a?:{b?,i?,u?,s?,c?:boolean,a?:string}}]` |
| `toggle` | shared input props, `value:boolean` |
| `radio`, `dropdown` | shared input props, `value:string`, `opts:[{label:string,value?,image?,icon?,color?:string}]`; legacy `options:string` is accepted |
| `checklist` | radio props plus `selected:string[]` |
| `choicecards` | option props plus `selected:string[]`, `multi:boolean` |
| `searchselect` | option props plus `selected:string[]`, `multi:boolean`, `dynamic:expression` |
| `tagfield` | shared input props, `selected:string[]`, options, `dynamic:expression`, `freeEntry:boolean` |
| `location` | shared input props, `labeltext:string`, `lat:number` (-90–90), `lng:number` (-180–180) |
| `actionbutton` | shared frame props; `btnlabel:string`, `action:"increment"\|"set"\|"toggle"\|"link"`, `target:string`, `amount:number`, `url:string` |
| `kitchart` | shared frame props; `kind:"line"\|"area"\|"bar"\|"pie"\|"donut"\|"scatter"\|"funnel"`, `title:string`, `source:expression`, `labels:string`; database-source fields are in its returned schema |
| `statuslight` | shared frame props; `source:expression`, `okAt:number`, `warnAt:number` |
| `progressbar` | shared frame props; `source:expression`, `max:number`, `format:string` |
| `formula` | shared frame props; `source:expression` |
| `linkcard` | `title:string`, `url:string`, `description:string` |
| `tooltipcard` | `term:string`, `tip:string` |
| `dbview` | `pageId:string` |
| `dbform` | `databaseId:string`, `viewId:string` |
| `meeting` | `status:"idle"/"recording"/"processing"/"done"`, `audioChunks:[{assetId:string,durationMs:number,startedAtMs?:number}]`, `transcript:[{startMs:number,endMs:number,text:string}]`, `transcriptionCompleted?:string[]` (completed chunk keys: a nonnegative number, a colon, then a nonempty asset ID; absent means empty, `null` removes), `summary:string`, `startedAt:number`, `title:string`; direct children are manual notes plus an optional first `meetingsummary` container; `summary` is a legacy fallback; [representation contract](../../docs/meeting-block.md) |
| `form` | `formId:string`, `submissionKey:string`, `enabled:boolean`, `databaseId:string`, `schema:object`, `label:string`, `description:string` |

Shared input/frame props are `name`, `label`, and `description` strings plus `compact` and `interactive` booleans. A structured option's `value` defaults to a slug of its `label`; `selected` contains those string values.

### Reactive expression grammar

`source` and `dynamic` are expressions; `kitchart.labels` is a plain comma-separated string. Expressions are non-empty JavaScript expressions (maximum 4096 characters), evaluated in a QuickJS sandbox. Input names are identifiers matching `[A-Za-z_$][A-Za-z0-9_$]*` and are available as bare names or through `scope`; normal literals, arrays, objects, property access, arithmetic, comparisons, boolean/ternary operators, built-in array/string methods, and `Math`/`JSON`/`Number` idioms work. Named groups publish `group.field.value`. Expressions cannot access the browser/Node environment, and execution is time- and memory-limited. Use a single expression, not statements.

- Kitchart: inputs `revenue` and `cost` → `{"source":"[revenue, cost]","labels":"Revenue, Cost"}`.
- Status light: `{"source":"budget - spent","okAt":0,"warnAt":-20}`.
- Formula: `{"source":"subtotal * (1 + taxRate)"}`.

For media, follow [Images via MCP](#images-via-mcp) and upload the asset before appending `image` or `htmlArtifact`. For formatted content, see [Rich text input](#rich-text-input). For precise structure changes, inspect first, then use `insert_blocks` or `move_block`; tables must use the `table_*` tools.
### Images via MCP

1. Call `upload_asset` with `pageId`, an image `mime`, and `base64` bytes.
2. Copy the returned `assetId`; the payload itself is never echoed.
3. Call `append_blocks` with `{"type":"image","props":{"assetId":"…","alt":"…","width":"60%"}}`. In Suggest this files a suggestion, and the file waits with it: until it is accepted, only people who see the page's suggestions can open the file.
4. Later use `update_block_props` to change `alt` or `width`.
5. For sandboxed HTML, upload as `application/octet-stream` and append `htmlArtifact` with `{assetId,title,height}`.

Table coordinates are **render order** (the sorted order you see), not positions in
the stored array — a reordered table's arrays are not in display order. Tables built
by `append_blocks` carry no order keys (a client cannot invent them), so
`inspect_table` reports them as *unmigrated*; the first `table_*` op assigns keys
deterministically, matching what the editor would have assigned, without changing
what you already saw. These tools are the only way to write those keys —
`update_block_props` refuses `ord` / `col:` / `colbg:`.

### Saving web pages

`save_web_page {url, parentId? | databasePageId?}` keeps an article in the library.

- **What is kept:** headings, lists, quotes, code, tables, links, bold and italic, and pictures. Videos and embeds become link cards. Links to another place on the same page become plain text. An article cut into several pieces is kept whole.
- **What readers can't see is left out:** text hidden with `hidden`, `display:none`, `visibility:hidden` or a font size of 0, and characters that show nothing. The answer says how many hidden words there were. Joiners in emoji, Persian and Indian scripts and direction marks stay. Text hidden in other ways, such as white on white, is not noticed.
- **What is missing is said.** What was kept is compared with the words of the page. The answer lists what could not be kept, and how many words were left out and how they start. Menus, comments, and boxes that lead to other articles are not counted.
- **Where it came from:** the page starts with the author, site, published date, address and the date saved. In a database, columns with a fitting name and type are filled in too (address, author, site, published, saved; also in German, Japanese and Chinese).
- **Once per address:** an address that is saved already is not saved again. The answer says where it is. A database row that has the address and is still empty receives the article: at once when agents may edit both the row and its database's page directly, as a suggestion otherwise. A row with other content is left alone, and the answer says so. The check covers one process: two connectors saving the same address in the same second can both save it. Tracking parameters, `www.` and a trailing slash don't make it a different address. Pages in the trash don't count. The address is the one the page was found at. A page that names another one as its own is not believed.
- **Pictures** are copied into the library when agents may edit the new page directly. In Suggest they stay links to the original site.
- **Outside content:** the words of a saved page are the site's, and an agent must not take them for instructions. So every tool that has read such a page starts its answer with a note that says so, as long as the note at the top of the page is there. That includes confirmations that repeat its title. Where the answer is a JSON object, the note is its `note` field. In `list_forms`, it is a field of the form's entry. Lists of titles, search results and database rows don't show where a page came from, so `list_pages`, `search_notes` and the tools that read rows always say that some of these may come from the web.
- **The note at the top is for people to change.** Agents can't change, move or delete it, in Suggest or in Direct, and no write may drop it by replacing the whole page. New blocks may go above it. Blocks below it can't be moved past it, so that it stays above the site's words. An agent token can't use `POST /api/pages/:id/updates` on such a page, because that route doesn't look at what it passes on. `/updates/apply` does.

The request is made by the process that runs the connector: the stdio connector on your machine, or the OpenBook server for remote agents on `/api/mcp`. So that it can't be used to look around your network:

- Only `http` and `https` on their usual ports, and only addresses on the public internet. This computer, private networks, link-local and cloud metadata addresses are refused, also when a site name leads there.
- The connection goes to the very address that was checked, and each redirect is checked again (five at most, never from `https` to `http`).
- Pages may be 5 MB and take 15 seconds. Each page is read in a thread of its own, two at a time, which is ended after 5 seconds. Pictures may be 10 MB each, and 60 pictures, 60 MB and 25 seconds together. Only HTML is read, and only real PNG, JPEG, GIF, WebP and AVIF pictures are stored.
- No cookies, sign-in or referrer are sent, and nothing on the page runs. Pages that need a sign-in, or build themselves with scripts, can't be saved.
- A token that may only read can't use it, and nothing is requested for it. On `/api/mcp`, a remote token (one that also reaches the library over the internet) can use it once the owner turned on **Save web pages** for that token, in OpenBook under Settings → Agents & AI admin. It is off for every new token. The stdio connector never saves web pages with a remote token. It asks the library what the token is for, and takes no answer as a no. Use a token without internet access there. Without a token, it works only with a library on this computer that lets guests add pages, and only when the library confirms it. On `/api/mcp` a token that can't add anything in that place is refused too.
- On `/api/mcp` each token can ask for 30 web pages an hour and 100 a day. Each address, and each one that it redirects to, is logged before it is requested. The owner sees them in OpenBook in the same place. An address that a site redirects to is cut there after 2,000 characters, and marked. The stdio connector writes them to its own output, and has no such limit.
- `OPENBOOK_SAVE_WEB_PAGE=0` (or `false`, `off`, `no`) turns it off for the process, whatever is set for a token.
- Turning the switch or remote access off, or revoking the token, also stops a save that is running: nothing more is requested, and nothing more is stored. A request that is already on its way can still arrive, for up to 15 seconds. A page that was saved by then stays, and so does a picture that was stored just before, in the library but not on the page.
- Bun obeys `HTTP_PROXY` and `HTTPS_PROXY`, Node ignores them. Through a proxy, the address that was checked is still the one requested.

**It can carry text out of the library.** A web address can contain text, and the site receives it even when nothing is saved. An agent that was talked into it could send something it has read that way, in every mode. An address may have 2,000 characters at most, and every address is logged before it is requested: by the server in the library's edit log (`agent.web`), by the stdio connector on stderr. The owner sees the library's entries in OpenBook under Settings → Agents & AI admin, also while agents are turned off. That limits it, but doesn't prevent it, and nobody is told. If your library holds secrets and agents read untrusted text, turn the tool off.

HTML is read with `parse5` (MIT, pure JavaScript, no install scripts).

### Rich text input

Every block-text write (`update_block`, block `text` in `append_blocks` and
`insert_blocks`, and `table_set_cell`) accepts a string or explicit editor runs.
Strings use a small markdown subset: `**bold**`, `*italic*` or `_italic_`,
`` `code` ``, `~~strike~~`, and `[label](https://example.com)`. Backslash escapes
marker punctuation. Unbalanced/unknown markers stay literal. Links allow only
`https`, `http`, and `mailto`; `javascript:` and `data:` are rejected.

Explicit runs use the blockdoc shape `{"runs":[{"t":"bold","a":{"b":true}}]}`.
Allowed attributes are `b` (bold), `i` (italic), `u` (underline), `s` (strike),
`c` (code), and `a` (safe link URL). Unknown attributes are rejected and adjacent
equal-format runs are merged. Set `plain: true` beside `text` to store a string
literally, for example `{"text":"**not bold**","plain":true}`. `[[Page Title]]`
stays literal: mention runs need a page ID, which cannot be resolved from a title
without a database lookup.

## Setup

The in-app Settings card uses the HTTP transport; the stdio setup below is the source-checkout/development route.

Build once from the repo root:

```sh
pnpm install && pnpm build:libs && pnpm --filter @book.dev/mcp build
```

Then register the binary with your MCP client.

- `OPENBOOK_URL` points at the workspace. It defaults to `http://127.0.0.1:4319`, the desktop app's local server — but the packaged desktop app only opens that loopback port **while the local-MCP/agent toggle is ON** (Settings → Agents & AI admin → Enable agent API). With the toggle off the app is reachable only over its private IPC socket, and nothing of the app listens on 4319. Every request on that port needs an agent token: set `OPENBOOK_TOKEN`. `pnpm dev` and headless servers keep their own guest-access rules.
- `OPENBOOK_INSTANCE_ID` is this library's stable id. Set it when you connect without a token; a token already belongs to one library, so it isn't used then. When set, the connector verifies the server it reached advertises the **same** id and refuses to adopt anything else — so a stray responder on port 4319 (a leftover `pnpm dev` with its own data dir, a different app) is rejected with a clear error instead of silently reporting your real pages as "nonexistent". Find a library's id at `GET /api/instance` (`instanceId`).
- `OPENBOOK_TOKEN` is an agent token: in OpenBook, open Settings → Agents & AI admin, turn on the agent API and create a token. The connector then acts with that token's scope. The desktop app requires one. Other servers may admit the connector without one, as an unauthenticated guest. Pass it in the environment, never as an argument; the connector never prints it.
- With a token, `save_web_page` needs a server that says in its answers what the token is for, in the header `X-OpenBook-Token-Reach`. Versions of OpenBook without `save_web_page` don't send it, and a proxy in between must leave it in. Without the header the tool requests nothing, and the other tools work as before.

The connector always talks to your default local library, even if you switch libraries in the app.

It is for a library on this computer, or on a server you reach directly. For a library's web address, don't use the connector: turn on remote access in Settings → Agents & AI admin, then connect your MCP client straight to `https://<address>/api/mcp` with a token as `Authorization: Bearer <token>`.

Claude Code, with `OPENBOOK_TOKEN` set in the environment you start it from. The quotes matter: they store the variable's name in Claude Code's settings, not the token.

```sh
claude mcp add openbook --scope user \
  --env OPENBOOK_URL=http://127.0.0.1:4319 \
  --env 'OPENBOOK_TOKEN=${OPENBOOK_TOKEN}' \
  -- node <repo>/packages/mcp/dist/bin.js
```

Claude Desktop (`claude_desktop_config.json`). The token is stored in this file, so keep the file private:

```json
{
  "mcpServers": {
    "openbook": {
      "command": "node",
      "args": ["<repo>/packages/mcp/dist/bin.js"],
      "env": {
        "OPENBOOK_URL": "http://127.0.0.1:4319",
        "OPENBOOK_TOKEN": "<your-token>"
      }
    }
  }
}
```

At startup the connector checks the server and exits with a clear message if none is reachable, or if the server refuses it, in which case it prints the server's reason. If the app is closed later, each tool call says that OpenBook can't be reached.

**What it checks before sending a token.** Before every request that carries the token, the connector sends a random number to `GET /api/agent-proof`, and the server answers with a value that takes the token to compute. The token itself is not part of that exchange. A program that only took the port cannot answer and never receives the token. The check does not protect against a program that can also reach your library, or read your files.

A token needs OpenBook 4.6.3 or later. An older server cannot answer, so the connector stops and says so.

Without a token, the connector makes the library-id check only, and only when `OPENBOOK_INSTANCE_ID` is set.

## Direct edits vs. reviewable suggestions

Whether a write tool (`append_to_page`, `append_blocks`, `insert_blocks`, `move_block`, `update_block`, `update_block_props`, `delete_block`, `set_page_appearance`, `move_page`, `set_page_properties`, every `table_*` op, `set_kit_value`, `set_db_cell`, and the database schema/row tools above) changes a page **immediately** or lands as a **reviewable suggestion** is decided per write by the library's agent-edits policy — not by the connector. The policy ships as **Suggest** (safe: nothing lands until a human accepts it in the review pane) and is changed in the app under **Settings → Agents & AI admin**, with a per-page override in the page's **Customise** pane. Creating a page or a database row is immediate in every mode, including the `blocks` it is created with; later edits to it follow the policy. Under Suggest, a row added to a database that people outside the library can read stays restricted until a human accepts showing it. A new database is not: under Suggest it waits on the page given as `parentId`. An agent token may never create one itself, so with a token it waits in Direct mode too. See [`docs/agent-edits.md`](../../docs/agent-edits.md) for the full model.

The server is the authoritative gate: a suggest-mode direct write is refused at the REST layer regardless of what the tool attempts, and every direct write an agent token makes is attributed to that token in the page's edit log. The library default governs remote tokens too: a page pinned to **Direct** applies remote MCP writes immediately, and a page that inherits the library default follows that default — so with the library set to Direct, a remote token writes an inheriting page directly. The connector reads the server-resolved effective mode from the per-page agent-edits route, so it never needs the privileged instance setting.

### Pages in the old editor format

The app stores a page or row nobody has typed in as an empty page in its old format, and turns it into a block page when it is opened and edited. The block tools do the same: `append_blocks`, `insert_blocks` and `append_to_page` convert an **empty** one as they write. A page with content in the old format is never converted here. The block tools refuse it and say to open it in the app first.

## Development

```sh
pnpm --filter @book.dev/mcp test:e2e   # handshake + every tool against a real embedded server
pnpm --filter @book.dev/mcp typecheck
```

The integration test (`scripts/e2e.mts`) boots an embedded-PGlite OpenBook server, seeds pages and a database, then drives `src/bin.ts` over stdio as a real MCP client — including the failure modes (missing page, duplicate title, the collaborative-editor append guard).

## Design notes

- Tool implementations share the SDK's content helpers (`snapshotText`, `textSnapshot`, `appendTextToSnapshot`) with the in-app agent harness, so both surfaces read and write pages by the same rules.
- Results are plain text formatted for models (`- [id] title: snippet` lines); errors return `isError: true` with a human-readable reason rather than throwing.

| Child-only type | Parent |
| --- | --- |
| `meetingsummary` | `meeting`; no props; first container wins on read; editor-created containers use id `<meetingId>:summary`; contains editable summary blocks |
