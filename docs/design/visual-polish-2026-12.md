# Visual polish · December 2026

**Owner decisions · 2026-12-22.** From the phase 1 proposal and Fable's review.

1. **Menu density.** Remove the setting. With every row at 28px it only changed text size.
2. **Exports.** Keep today's look for now. The standalone viewer stays byte-identical on every polish card, until the export mirror work (FF-6) rules on it. Shared components keep a viewer copy of any class string the app changes.
3. **Selection in Settings.** Use a quiet selected style. Solid accent means an action.
4. **Compact controls.** 28px with a mouse and 36px on touch. The pointer type decides (`pointer: coarse`), not the window width.
5. **Mix off.** The changes apply with Mix off too, except the two that only exist in Mix: the off switch edge under a focus ring, and editor field focus under increased contrast.

## App corner radii

- Controls 24px and taller use 6px (`rounded-md`). Menus and toasts use 8px (`rounded-lg`), and dialogs use 12px (`rounded-xl`).
- Marks 20px and smaller and shapes nested inside a 6px container use an explicit `rounded-[4px]`. The 16px tab close button and the Settings segment inside its 2px track inset both use this rule. For a single corner, keep the direction, as in `rounded-tl-[4px]` on the menu arrow.
- Pills, avatars and focus rings around circular icons use `rounded-full`. The chrome lint warns on bare `rounded` and `rounded-sm` so each 4px choice stays explicit.

## Sidebar and page header

- Everything in the sidebar starts 12px in: a 4px gutter, then 8px inside the row. That covers navigation, section headings, Favorites, Suggested, the first-run actions, the library switcher and the profile. Pages in the tree start further in, to leave room for the arrow, and line up whether or not they have subpages.
- Section headings are 12px, medium weight and muted.
- Page header buttons are `IconButton`s at 28px, or 36px on touch.
- The Customise and Review glyphs line up with the title's left edge.
- Header actions arrive together with the page. Share is there before the server says whether it can share, and works like Share in the "…" menu, so nothing moves on load.
- The save status and the published-page globe sit left of every header button, so no button moves when they appear.
- The breadcrumb shows only the current page when its bar is narrower than 28rem, such as beside a split. It used to run under the buttons.
- When the header is narrower than 32rem, on a phone or beside a split, "Saving" and "Saved" are only spoken by screen readers. A failed save shows as a red icon in place of Present, which is also in "…". Its menu gives the message and any actions, and both stay until a save succeeds, not blinking with each retry. The longer trash and conflict messages do this below 56rem. The published globe takes the place of the Share icon, because both open Share.
- A narrow page header, on a phone or in a small window, keeps only the sidebar button, Back, the title and "…". The title takes all the room that is left.
  - The other buttons move to the top of "…", in the order the header has them. Present opens full screen in one tap, with Presenter view under it. Forward comes last, and only when there is a page to go forward to and the title bar doesn't have it.
  - Nothing in the folded menu opens a submenu, because it would run off the screen. Export replaces the rows with its formats, under a Back row. The left arrow also goes back, and Escape closes the menu, as in a submenu.
  - Every menu follows the same rule, whether a button or a long press opened it: in a touch window narrower than 768px, its submenus (Present, Export, Turn into, colours, image size, view type, colour mode) show their lists in place. On touch, a context menu also slides back when its far edge would leave the screen, and lifting the finger that opened it never picks a row. Mouse menus keep their submenus and their place at the pointer.
  - One long press opens one menu: the innermost, as with a right-click. The page menu is on the page's margin and the "…" button. A touch near the left edge no longer shows the sidebar; only a real mouse resting there does.
  - A failed save and the published globe stay in the header, beside "…".
  - It folds below 32rem on touch, where buttons are 36px, and below 27rem with a mouse. Both are measured inside the header's 8px side padding, so with a mouse that is a 448px header. A page beside a split at 1280px, or beside the docked sidebar, stays whole, and a window that is made narrower folds the header only once. Just above the fold a long title still has about 135px.
  - The header's own width decides, not the window's, so a page beside a split folds too. With a mouse, Close split stays in the header, because opening the split is what narrowed it.
  - A split pane's header has no title, so it folds only on touch. With a mouse its 28px buttons fit.
- The assistant's button sits left of Split view. It is there only when the server answers this person and an engine is chosen, so a signed-out visitor never sees it.
  - While the panel is closed, a dot on the button shows a reply in progress (grey), one that finished or failed and is not yet seen (blue) or an approval waiting (orange). An approval outranks the rest and stays until it is answered. The dot never moves. The button's name and tooltip say the same in words, and a screen reader hears of an approval once.
  - Open, the button is filled and takes Split view's place, since both would close the pane.
  - It leaves for the top of "…" first, below 32rem with a mouse and 37rem on touch, so the title loses no room. The dot and the words are then on "…", and at the right of its "Ask the assistant" row.
  - Split view is left out of the menu when the window is narrower than 768px, because two pages don't fit.
- A menu closes before the dialog it opens.
- Opening a page scrolls the tree just far enough to show its row, also on a cold load. It stops once the person touches the list, and only the list itself scrolls.

### The current page

`lib/sidebarColours.css` sets these colours for the sidebar, the Settings list and window tabs. It is app-only.

- Selected is the accent. Hover is neutral: 6% of the sheet's text colour. They used to be two strengths of the same blue, and in dark mode hover was the stronger one.
- The selected fill is 18% accent plus 9% text colour in light, and 20% plus 6% in dark. The text colour is there for pale accents such as Butter and Mint, which disappear on a light sheet on their own.
- The label is text colour with a quarter of the accent mixed in, so it stays readable. Weight never changes. There is no bar at the row's edge: the fill is enough (there used to be a 2px one).
- On the full-accent sidebar the accent can't mark anything, so both states are veils. Selected is 40% in light and 14% in dark, well over twice as strong as hover. In light it was 28% until the bar went, which left Butter's row too faint (1.11, now 1.17).
- Home is marked like a page row. Under forced colours the current row gets an outline.

Measured with the default accent. "Before → after", as contrast ratios. The Mix values after the change are within 0.02, except in light, where they are 1.53, 1.12, 1.36 and 7.87.

| Sidebar | Selected on sheet | Hover on sheet | Selected on hover | Label on selected |
| --- | --- | --- | --- | --- |
| Tinted, light | 1.21 → 1.50 | 1.14 → 1.11 | 1.06 → 1.35 | 3.46 → 6.24 |
| Tinted, dark | 1.28 → 1.63 | 1.39 → 1.13 | 1.09 → 1.44 | 4.44 → 5.17 |
| Full accent, light | 1.33 → 2.06 | 1.20 → 1.15 | 1.11 → 1.79 | 6.12 → 9.45 |
| Full accent, dark | 1.45 → 1.49 | 1.24 → 1.15 | 1.17 → 1.30 | 6.29 → 6.09 |

The neutral sidebar matches the tinted one. `sidebarColours.test.ts` checks every accent in every mode.

## Hover, focus and text

- A filled button gets darker or lighter on hover and press, always away from its label. Each step is at least 1.10:1, and label contrast rises. `lib/fillStates.ts` works the colours out for every accent.
- With Mix, the off switch keeps its edge under a focus ring, and a focused editor field keeps a full ring under increased contrast.
- Under Reduce Motion, colour changes are immediate.
- Small text uses the plain muted colour. Fainter tints of it fall below 4.5:1.

## Databases

- An empty view says whether search, filters or both hide its rows, and how many. Filters are named only if they leave no rows on their own. If they let rows through, only the search is named and only those rows are counted.
- The button clears exactly what the message names. Filters are saved on the view, so clearing them shows a toast with Undo, and people who can't edit are only offered search.
- After a clear, focus moves to the search field. On touch it doesn't, because the keyboard would cover the rows.
- The message is centred in the visible part of the table. Grouped layouts keep their groups below it.
- Below 640px, a database page uses the full width.
- Toolbar icon buttons follow the ladder: 28px with a mouse and 36px on touch. Add view is one of them.
- In a narrow split the toolbar gives way by its own width, in this order. Phones scroll it sideways instead.
  1. Below 672px the row count goes.
  2. Below 576px the other views show only their icon. Views of the same type keep their names, because their icons are the same.
  3. Below 512px Group and Fields fold into View options, which already has both and now shows "…". Focus returns there when the Group chip's menu closes. The Group chip and a board's Collapse all go too, because View options has them. From here on the toolbar stays one line: views that don't fit scroll, fading out at whichever edge cuts them off, and a menu beside them lists every view by name.
  4. Below 448px the search field shortens.
  5. Below 384px the open view, New and Search show only their icon. The search field opens on focus and stays open while it has text.
  6. Below 256px, as in a column of a page, the tools scroll in their line.
- A board's empty columns are open, each with New for people who may add. They fold only if "Collapse empty groups" is on or someone folds them. Lists, tables, galleries and timelines still fold empty groups at first.
- Columns that go on past a board's right edge fade out there. Scrolled to the end, the last one is clear of the fade.
- "No value" is a board's last column, but comes first if it holds the only cards when the board opens. It then keeps its place until the board is opened again, so no column moves under someone's hand.
- In a row made with "New row", Enter saves the name and starts the next row, which is only a name on the screen until it has one. Enter or Escape on an empty new row ends it and leaves nothing behind, unless somebody else has filled it meanwhile. In an older row Enter saves the name and the cursor stays.
- A typed name that can't be saved stays where it was typed, marked "Not saved", with Try again and a cross to discard it. Trying again never adds a row twice.
  - A new row's name stays above "New row", in the Name column and on one line like any row. The rest stands in the rest of its row, also when the table scrolls sideways. In a table narrower than 480px the two buttons are icons beside the name.
  - A row that exists keeps its values, so its icons always stand beside the name, instead of the row's tools. While several names are unsaved, the words "Not saved" stand there too, in a Name column of about 300px or more. Instead of the cross, an arrow brings back the name the library has, and says which.
  - On touch each button takes taps from 36px.
  - With one of them, Try again stands in its row. With more, one line at the foot of the table counts them and has Try again for all. The rows keep only their mark. They stay in sight while they are tried. They are also tried when the connection returns, when another name is saved, and by themselves after 5 seconds, then ever less often up to once a minute. By itself, nothing replaces a name that somebody else has given the row since.
  - Where nothing shows them, one message says so for all, and again if Try again in it fails. The window asks before it closes with one.
  - Names typed with another account are never shown or saved with this one. A line at the foot of the table says that they are there and that signing in with that account saves them, and so does a message when they keep the window from closing. Neither says whose they are. They can be discarded, after a question.
- What is being typed in a row's name stays if somebody else renames the row meanwhile, and is saved if the table goes away.
- A row's tools stand at the edge of its name, and the name gives way while they show, so they never lie over it. No column moves. On touch they always show, 36px apart. In a narrow window only "…" is left, and its menu has the others.
- A row opens beside the page if that leaves the page 448px, and over it if not: with a docked sidebar, in windows below about 1214px. Closing it goes back to the same place in the table and to the button that opened it: with Escape, or with the button in the pane's corner, which names the page underneath. Other panes still cover the page only below 768px.
- While the text above a database is one line, the line sits close under the title. It keeps its height, so focus never moves the database.

### Property groups in the table

- Group names sit in a quiet row above the column names, 24px high with a mouse and 36px on touch. A table with no grouped column on show has no such row and looks as it did.
- Showing groups never moves a column. The order stays the view's own, or the database's when the view has none. A group whose columns are apart is named above each stretch.
- Columns in no group have a blank space above them.
- Hiding a group hides it on the page only. The table still shows its columns and its name, because each view chooses its own columns under Fields. The page's property settings say so while a group is hidden.
- Pressing a name folds the group into one narrow column with a count, where its first stretch was. Folding lasts for the visit, like folding groups of rows, and saves nothing.
- A dragged column joins the group of the column it is dropped on, and the group's name lights up first. Dropped on a name, it goes to the end of that stretch. Dropped on a column in no group, or on a blank space, it leaves its group. The blank space above "+" is always there for this.
- The column menu has the same choice under Property group, for touch and the keyboard.
- "New group…" is the last choice there, under a divider. The group is named in place and takes the column. A name already in use means that group. Escape drops the name, and anything else that leaves the field keeps it.
- The ⋯ button beside a group's name (on hover or keyboard focus, like a column's), a right-click or a long press renames or deletes the group. Clicking the name still folds it. Deleting keeps its columns. The field sits over the name and stops at the group's right edge, so no column changes width.
- A new group and the column's move into it are saved one after the other. If someone else has just moved the column, their move stands and the new group is still kept.
- In a view with its own column order, a drag changes only that view's order. The group belongs to the property, so it changes in every view.
- The name stays beside the frozen first column while its columns scroll past.

### One-line table cells

`lib/tableCells.css` is app-only. The page, forms, other layouts and the viewer keep wrapping.

- Tags, relations, dependencies, files, status, dates, formulas, people, links and text stay on one line and scroll sideways inside the cell, so a row stays 33px high (37px with an image). Other types already fit.
- When the table has room, columns are as wide as before. When it doesn't, none is wider than its minimum just to fit one long value.
- The last 12px of a cell fades into the cell's own colour, so a long value never looks complete. A value that fits ends before the fade. The fade is a still overlay, and there is no scrollbar.
- A cell scrolls only while the pointer rests on it (60ms, and only if its value is cut off) or it has focus, and goes back to its start afterwards. On a touch screen every cell of the rows in view scrolls, once the page comes to rest. A browser tracks every scroller on every frame, which made 300 rows of them far slower to scroll.
- Once a cell reaches its end, the next swipe or wheel turn moves the table. Vertical scrolling always moves the page.
- Arrow keys scroll the focused cell. Text scrolls with its caret and returns to its start when you leave it.
- A cut-off cell, name or group name shows its full text in a tooltip after 600ms with the mouse or keyboard focus, one value to a line, up to 320px wide and twelve lines. Typing, pressing, scrolling or opening a menu puts it away; a field that only has focus stops it for its own cell alone. There is none on touch, or when everything fits. One tooltip serves the whole table, and a cell is measured only after that rest.
- "+" and "Open" stay at the cell's right edge, and values pass beneath them.
- On touch, a cell's menu opens on the tap, not the press. It used to open under a finger that was starting to scroll.
- Wrap cells, in View options, brings wrapping back for one view. It is saved as `wrapCells`, an optional field.

## Printing a page

`lib/print.css` is app-only. Exports and the viewer keep print rules of their own.

- The document alone prints, on as many sheets as it needs. The app around it, and controls for editing, don't.
- Paper is white, so a dark page prints with its light theme. `ThemeProvider` switches for the length of the print.
- Images, callouts, quotes and table rows move to the next sheet whole when they fit on one. A heading or a table's title stays with what follows. Code does the same up to about half a sheet, and splits when it is longer.
- A table's heading row repeats on every sheet. Every value wraps and shows in full, without a fade.
- A database table prints as a table up to 6 columns upright, or 10 on its side (A4). Both limits count Name. With more, each row prints as a record: its name, then every value under its column's name, with the names of property groups above the first of theirs. One rule separates records, and nothing separates groups. Only where a field of no group follows a group, a thin line under each group's name runs above that group's fields, as in the table's heading. Smaller type or turned sheets would be harder to read, or go against the paper someone chose.
- What is folded on screen prints open: toggles, accordion sections, every tab under its name, and groups. Afterwards the page is as it was, and nothing is saved. Locked steps stay locked, and code hidden by its author stays hidden.
- Printing never writes, uploads, loads or starts anything. Inside something closed only plain blocks print (text, lists, code, tables of text, images held in the page). Anything else, and any block the app doesn't know, prints a line saying it was closed (`usePrintOnly`).
- A meeting prints only the tab that is open, so a printed summary never carries the transcript.
- Speaker notes don't print, as in exports.

## Toasts, trash and dialogs

- Toasts have 8px corners, rise 4px as they fade in over 160ms, and fade out in place over 120ms, the exit of the same tier. A leaving toast can't be used.
- A toast's button moves to a line of its own when it would leave the message less than 8rem, or more than about two lines.
- The app never restarts for an upgrade by itself. The download ends with "OpenBook 5 is ready" and Restart, in the notice and in Settings, and waits. Nothing is installed until Restart is pressed. Closed, the notice comes back a day later, for a moment.
- Restart checks that this machine would still get the version it downloaded. If not, or if there is no answer, it isn't installed, and the message says whether it was withdrawn or a newer one came out. A waiting upgrade gives way to a security update.
- The word is "upgrade" for a new major version and "update" for the rest.
- Solid red is only for the step that deletes. "Empty trash" is outlined, because it opens a confirmation. Row icons are muted and turn red on hover or keyboard focus.
- Red text uses `--danger-ink`, never the button red, which is too faint to read. Its hover is a faint red wash with deeper ink, so contrast never drops below the resting state.
- Small outlined buttons use 12px text, including Undo in a toast.
- Dialog headers align left at every width. About stays centred.

## Control sizes

Set a control's height with its `size` prop. A height class at the call site does not work: `tailwind-merge` does not know `h-control-lg`, so it keeps both classes and the 36px one wins. That is how #437 made compact controls grow. `controlSizes.test.ts` fails when a `Button` or `IconButton` gets a height class.

`lib/touchControls.css` holds the touch rule. It raises `--height-control-sm` to 36px in the app, and `ob-compact` gives the same floor to compact controls that are sized another way. Two places keep 28px on touch:

- the document, because it has to match its export
- window tabs, which have to fit a 38px titlebar

Rows in menus, selects, the command palette, the slash menu and Move to… are 36px on touch, also when the menu opens inside the document. Rows with an excerpt keep their taller height. Menus stop at the edge of the screen and scroll.

Two helpers cover controls where a bigger box would look clumsy. `ob-hit` gives a small glyph a 36px tap area without moving it. `ob-tab-add` makes New tab fill the 36px tab strip, which clips anything larger.

The 24px and 20px icon buttons inside rows and table cells don't grow.

### Slash menu

The slash menu keeps the caret in the document, so it can't be a Radix menu. `lib/slashMenu.css` gives it the same look through its `ob-insert-menu` class: 14px regular labels, 16px icons, 6px row corners, 12px medium headings, the travelling `--menu-fill`, and the 160ms entrance from the side it opens on. The lit row changes colour only, never weight. The file is app-only, so exports keep `index.css`'s rules. The mention, emoji and page link pickers still have their own look.

### Number steppers

`lib/steppers.css` is app-only, so exports keep their look. The signs use the full text colour and the dividers are visible. Under increased contrast the edges reach 70% of the text colour, with a 2px focus outline.

### Sites changed

Sizes are width × height in CSS pixels. "Measured" means read from the running app at 1280 × 860; the rest follow from the classes.

| Site | Before | Mouse | Touch | |
| --- | --- | --- | --- | --- |
| Sidebar: Home, Search, Settings, Trash | 36 high | 28 | 36 | Measured |
| Sidebar page rows, Favorites, Suggested | 28 high | 28 | 36 | Measured |
| Empty sidebar: New page, Templates | 36 high | 28 | 36 | Measured |
| Sidebar toggle | 32 × 32, or 36 × 36 below 768px | 32 × 28 | 36 × 36 | Measured |
| Library switcher in the titlebar | 36 high | 28 | 36 | Measured |
| Back, Forward, Split view | 28 × 28 | 28 × 28 | 36 × 36 | Measured |
| Settings list | 36 high | 28 | 36 | Measured |
| Settings: full screen, close | 28 × 36 | 28 × 28 | 36 × 36 | Measured |
| Settings: remove an extension | 28 × 36 | 28 × 28 | 36 × 36 | Measured |
| Settings: remove a store, a registry or a skill | 28 × 36 | 28 × 28 | 36 × 36 | |
| Settings: remove a library | 32 × 36 | 28 × 28 | 36 × 36 | |
| Trash: restore, delete | 28 × 36 | 28 × 28 | 36 × 36 | Measured |
| Agent panel: new chat, stop, send | 28 × 36 | 28 × 28 | 36 × 36 | |
| Version history: Preview, Compare, unchanged lines | 28 high | 28 | 36 | Lost `h-6` class removed |
| Library switcher in the sidebar (no titlebar) | 36 high | 36 | 36 | Lost `h-12` class removed |
| Menu, select, palette, slash menu and Move to… rows | 28 high | 28 | 36 | Measured |
| Split pane header | 24 high | 28 × 28 | 36 × 36 | Measured |
| Page header: Customise, Review | 24 × 24 | 28 × 28 | 36 × 36 | Measured |
| Page header: Set owner, Verify | 28 high | 28 | 36 | |
| Database toolbar icons | 24 × 24 | 28 × 28 | 36 × 36 | Measured |
| Database: Add view | 26 × 22 | 28 × 28 | 36 × 36 | Measured |
| Breadcrumb arrow | 20 × 20 | 20 × 20 | 20 × 20, taps 36 × 36 | |
| Tab bar: New tab | 24 high | 24 | 36 × 36 | |
| Artifact overlay: close | 32 × 36 | 32 × 36 | 32 × 36 | In the viewer, so unchanged |

Every `Button size="sm"` and small field also grows from 28px to 36px on touch.

## Settings

- The rail has three parts: title and search, a list that scrolls, and a profile chip that stays in view. At 1280 × 860 with a mouse the list fits without scrolling. On touch, with 36px rows, it scrolls.
- The open tab is marked by colour only: a quiet fill and a tinted icon, with no change of weight (owner ruling, 2026-12-23). Its label keeps the full text colour, because accent text on the fill is below 4.5:1 with Mix off.
- The fill is the sidebar's selection colour in light and dark, and hover is neutral. See [The current page](#the-current-page).
- Colour mode is a segmented control with a raised segment that slides in 160ms. It is 28px high (it was 32px), and the chosen label changes colour, not weight. Screen readers hear one radio group. See [First Able controls](./able-adoption-2026-12.md#first-able-controls).
- The accent swatches use a tint with a stronger border and set `aria-pressed`. Swatches and segments get outlines under increased contrast and forced colours.
- Below 640px a picker replaces the list, and a search button opens the search field.
- With the full-accent sidebar, the search field's focus ring uses the rail's text colour. The accent ring can't be seen on an accent fill.
