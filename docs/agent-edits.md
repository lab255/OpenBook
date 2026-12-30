# Agent edits

OpenBook lets agents — both the built-in AI and external MCP clients (Claude
Desktop, Claude Code, your own agent) — help write your pages. The **agent-edits
policy** decides whether those writes land **immediately** or wait for you as a
**reviewable suggestion**.

## The three modes

| Mode | What an agent write does |
| --- | --- |
| **Suggest** (default) | Every agent change is queued as a suggestion in the review pane. Nothing changes the page until you accept it. A human stays in the loop. |
| **Direct** | Agent writes apply immediately, with no review step. The change is attributed in the page's history. |
| **Library default** (per page only) | The page follows whatever the library-wide default is set to. This is where a page starts. |

Resolution is simple: a page's own **Suggest**/**Direct** always wins; a page set
to **Library default** falls back to the library-wide mode; and if no library
default has ever been set, the safe **Suggest** applies. A database row has one step in
between: with no mode of its own it follows the page its database is on, if that page is
set to **Suggest**. This can only add a review. A database's page set to **Direct** says
nothing about its rows, which then follow the library. A page under a row is not a row: with
no mode of its own it follows the library, whatever the database's page is set to.

The policy covers the **content** of a page. Changes to databases and to the page
tree are separate, and work the same in every mode. For the built-in AI:

- **Creating a page or a database, adding a row, and editing a row's cells** apply
  immediately.
- **Everything else asks you first**: moving rows to the trash, adding, renaming or
  changing a column, renaming a database, and moving a page. The assistant shows exactly what will change, and your answer covers only
  that. If something it showed has changed by the time you allow it, or an hour has
  passed, nothing is done.
- **Don’t allow** stops every immediate change for the rest of that reply, on every
  page. Edits to a page's content then wait for your review, even on a **Direct** page.

Scripts that call the assistant's API have nobody to ask, so changes that need
approval are left out and the reply says so.

## Where to set it

There are two controls:

1. **The library default — Settings → Agents & AI admin.**
   The mode every page inherits. Only the library owner can change it. Ships as
   **Suggest**.

2. **The per-page override — the page's Customise pane.**
   Open the Customise pane from the page header and pick **Library default**,
   **Suggest edits for review**, or **Edit page directly** for that one page. An
   override takes effect immediately and beats the library default in both
   directions (a page can be more or less permissive than the library).

## The built-in AI

The built-in AI runs under **your own session** — the server cannot tell its
writes apart from yours — so the suggest-vs-direct choice is enforced in the app
as its proposals come back. Under **Direct**, an AI edit applies at once and
leaves no leftover review card; under **Suggest**, its proposals appear as
review cards you accept or reject. The AI honours both the library default and a
per-page override.

## Remote agents (MCP / personal access tokens)

An external MCP client authenticates with a **personal access token (PAT)** you
mint under Settings → Agents & AI admin (the agent API is off by default). A
remote agent's writes are governed the same way, and the **server is the
authoritative backstop**: a direct write to a page that resolves to **Suggest**
is refused at the REST layer no matter what the tool tries, so a bug or a
misbehaving client can never out-privilege the token. A token also cannot change
the agent-edits policy itself (that is owner-only) — it can only write within it.

Creating something new applies at once in every mode: a page, or a database row, along
with the content it is created with. Nothing you already have changes. Edits to it
afterwards follow the policy like any other page.

A row normally follows the visibility of its database. If that database can be read by
people outside your library and its page is on **Suggest**, a row added with a token or
the MCP server stays restricted: only the owner sees it, its title and properties
included, until you accept showing it. That suggestion waits on the row's own page, so
the people who can read the database cannot read it. On **Direct**, the row is public at
once, as if you had added it.

Comments and suggestions are shown to members of your library and to people a page is shared
with. Others who can read the page, because it is public or open to everyone who is signed
in, can add a comment or a suggestion but don't see any, their own included. A suggestion to
change a row, and the comments on it, are shown only to people who can read that row. A
member's token sees them only on a page that is shared with that person's account. Sharing it
with their email address is not enough for the token.

The library itself decides who a comment or suggestion is from, not the app that sends it. It
shows the name of the person who is signed in, or the name of the agent token, which it marks as
an AI agent. What the built-in assistant suggests also says who asked it. Somebody who is signed
in but isn't the owner, a member, or somebody the page is shared with is marked **not a member**.

Whoever isn't signed in is shown by the name they gave, with the mark **visitor**, because anybody
can give any name. Without a name they are just **Visitor**. That includes an MCP client that
connects without a token, which a server you run yourself may allow, and an agent whose token a
visitor made. On a server without sign-in everybody is a visitor, also you in your browser. Only
on the device that holds the library are you shown without a mark, by the name in your profile.

A **file** that an agent uploads to a page in **Suggest** waits in the same way. Until it is
part of the page, only those who see the page's suggestions can open it. If you reject the
suggestion, the file never becomes part of the page, and is deleted like other unused files,
at the earliest a day later. The page's mode at the moment the file is stored counts, and a
token that is revoked before then stores nothing. A page the agent created itself, and a row,
follow the same rule. A server from before this rule would show the file at once, so the
connector uploads nothing there in **Suggest**.

A **new database** is different, because a token may not create one itself. It is always
proposed, on the page the agent wants to put it in, and nothing appears in your library
until you accept it. Accepting a new page or database adds a page to the library, so it takes
somebody who may add pages: the owner or an admin. Whoever is only invited to edit the page it
waits on can read and reject it. A proposal can only show files that were uploaded to the page it
waits on.

**Saving a web page** (`save_web_page`) creates a page or a row, so it applies at once
in every mode. The mode decides about its pictures. In **Direct** they are copied into
your library. In **Suggest** they stay links to the original site. The one thing it may
change is a database row that already has the address and is still empty. The article
goes into that row at once if both the row and its database's page are in **Direct**,
and waits for your review otherwise. The tool gives an agent no access to your library
it didn't have. A token that may not add pages can't use it.

It is the one tool that reaches beyond your library. The OpenBook server (or the connector
on your machine) requests the address, public web addresses only. The
[connector's README](../packages/mcp/README.md#saving-web-pages) lists the limits, and
`OPENBOOK_SAVE_WEB_PAGE=0` turns it off for everybody. The built-in AI does not have this tool.

The words of a saved page are the site's, not yours. Whenever an agent reads such a page, or
is told its title, the answer says so, and that it must not follow instructions in it. The
built-in AI gets the same note. It also receives the page you are looking at as part of the
conversation, apart from its own instructions. The note makes it less likely that an agent
is tricked. It can't rule it out.

Whether a page is from the web is read from the block at its top, which names the site and
the address. So agents can't change, move or delete that block, in **Suggest** or in
**Direct**, or move blocks from below it to above it. You can. If you delete it, agents take the page's words for your own.

An address can contain text, and the site receives it. So an agent that was tricked could
send out something it has read, in **Suggest** too. For that reason:

- Tokens that may only read can't use the tool.
- For **remote tokens** it is off until you turn it on, for each token on its own: Settings →
  Agents & AI admin → **Save web pages**. Only the owner and admins can. It takes a token that
  can write, and works only on `/api/mcp`, where your library makes the request and logs it.
  The connector on your machine never does it with a remote token.
- Turning it off, revoking the token or turning remote access off stops a save that is
  running: nothing more is requested, pictures included, and nothing more is stored. A request
  that is already on its way can still arrive, for up to 15 seconds.
- A token can ask for 30 web pages an hour and 100 a day, with or without internet access.
- Each address is logged with its token before it is requested, and so is each one that it
  redirects to. If that fails, nothing is requested. The list is in the same place in Settings, with
  every change to the switch. It goes back as far as the edit log, 90 days. The addresses
  of a page's pictures are not in it. The connector on your machine writes the addresses to
  its own output instead.
- Addresses are limited to 2,000 characters.

The list shows what was sent. It doesn't warn you.

The library default governs remote PATs too. A page pinned to **Direct** applies
a remote MCP write immediately; a page that inherits the **Library default**
follows that default — so with the library set to Direct, a remote agent writes
an inheriting page directly, exactly like the built-in AI. The connector learns
the resolved mode from the server (the per-page agent-edits route returns the
effective mode), so it never needs to read the privileged instance setting, and
the server write-gate remains the authoritative backstop either way.

## The audit trail

Every agent change is accountable — there is no hidden write path:

- **Direct writes** are recorded in the page's **edit log** and carried in the
  block's authorship. A remote agent's direct write is attributed to its **agent
  token** (shown as an "(agent)" author), never silently credited to you.
- **Suggestions** are visible in the **review pane** until you accept or reject
  them; accepting one replays it through the same editor path a manual edit takes.
  A suggestion can only change the page it is filed under, or the database that page
  hosts, and its card shows what accepting it would change there.

Direct mode leaves **no shadow suggestion** behind: the change is applied and its
provisional review row removed, so the edit log and block authorship are the
single source of truth for what an agent changed.
