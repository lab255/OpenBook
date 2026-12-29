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
default has ever been set, the safe **Suggest** applies.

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

A suggestion to change a row, and the comments on it, are shown only to people who can
read that row.

A **new database** is different, because a token may not create one itself. It is always
proposed, on the page the agent wants to put it in, and nothing appears in your library
until you accept it.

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
