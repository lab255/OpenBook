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
- A menu closes before the dialog it opens.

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

## Toasts, trash and dialogs

- Toasts have 8px corners, rise 4px as they fade in over 160ms, and fade out in place over 120ms, the exit of the same tier. A leaving toast can't be used.
- Solid red is only for the step that deletes. "Empty trash" is outlined, because it opens a confirmation. Row icons are muted and turn red on hover or keyboard focus.
- Red text uses `--danger-ink`, never the button red, which is too faint to read. Its hover is a faint red wash with deeper ink, so contrast never drops below the resting state.
- Dialog headers align left at every width. About stays centred.

## Control sizes

Set a control's height with its `size` prop. A height class at the call site does not work: `tailwind-merge` does not know `h-control-lg`, so it keeps both classes and the 36px one wins. That is how #437 made compact controls grow. `controlSizes.test.ts` fails when a `Button` or `IconButton` gets a height class.

`lib/touchControls.css` holds the touch rule. It raises `--height-control-sm` to 36px in the app, and `ob-compact` gives the same floor to compact controls that are sized another way. Three places keep 28px on touch:

- the document, because it has to match its export
- menus and lists, which set their own row height
- window tabs, which have to fit a 38px titlebar

The 24px and 20px icon buttons inside rows, table cells and toolbars don't grow either.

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
| Artifact overlay: close | 32 × 36 | 32 × 36 | 32 × 36 | In the viewer, so unchanged |

Every `Button size="sm"` and small field also grows from 28px to 36px on touch.

## Settings

- The rail has three parts: title and search, a list that scrolls, and a profile chip that stays in view. At 1280 × 860 with a mouse the list fits without scrolling. On touch, with 36px rows, it scrolls.
- The open tab is marked by colour only: a quiet fill and an accent icon, with no change of weight (owner ruling, 2026-12-23). Its label keeps the full text colour, because accent text on the fill is below 4.5:1 with Mix off.
- In light, that fill is the sidebar's stronger selection wash. The plain wash is 1.13:1 against the rail in Mix, fainter than hover (1.14:1); the stronger one is 1.20:1. Dark keeps the plain wash (1.28:1 or more), because with Mix off the stronger one is the same colour as hover.
- Colour mode is a segmented control with a raised segment, and the accent swatches use a tint with a stronger border. Both set `aria-pressed`, and both get outlines under increased contrast and forced colours.
- Below 640px a picker replaces the list, and a search button opens the search field.
- With the full-accent sidebar, the search field's focus ring uses the rail's text colour. The accent ring can't be seen on an accent fill.
