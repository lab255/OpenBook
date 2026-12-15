# Able in OpenBook · December 2026

**Recommendation** — Keep the OpenBook kit as an opt-in trial. Keep white paper, the warm desk and today's geometry. The clearest gains are the selected page label and the ability to find a field before clicking. I would take those changes first. I would hold the dark reading surface for another pass. Several paragraphs of near-white on near-black look harsher than today's page.

**Owner decisions**

1. Approve the stronger control edge on inputs, selects and checkboxes. The general line token stays quiet. Today the same input token also draws outline buttons, icon pickers and the off switch. I'd split those consumers before rollout. In particular the library icon looks like a second text field. Empty document checkboxes actually get lighter because their old edge was text ink.
2. Choose how far to take the palette. I'd keep the paired selection ink and wash, retain today's dark reading contrast and reserve the stronger dark ink for short labels. The house kit makes a useful reference. Its cool grey page and very round overlay corners work less well with this density.
3. Keep named accents authoritative. Decide separately whether weak user-selected combinations should be corrected for contrast. The preview never rewrites a saved choice.

## Review the renders

Open **comparison.html** in the accompanying `ads1-captures` directory. It contains all 36 Chromium renders offline. Choose a scene and press 1, 2, 3 or 4 for Today, OpenBook, Able house or all three. D switches schemes. Click a capture to see its original pixels. Escape returns to the comparison. All three use the real OpenBook components. These are kit comparisons through the bridge, before any component migration.

The [capture spec](../../packages/web/e2e/able-comparison.spec.ts) fixes the desktop shell at 1280 × 860, the Reading room fixture, selected page, mouse position, loaded fonts and reduced motion. It reopens overlays after switching because FluidHover measures corner geometry on entry. A live switch with a menu already open can leave the old hover shape until re-entry. No motion judgement follows from these stills.

| File stem | State held across versions | Polish judgement for the OpenBook kit | Deliberately retained |
| --- | --- | --- | --- |
| document | Reading room, tinted sidebar, one completed item | **Legibility** improves for the selected title and rail, despite a paler wash. Dark text is harsh and the page almost merges with the desk. Empty boxes are less obvious. | Page width, type, tree indent, check marks and white paper in light mode |
| settings | Settings → General, English, both switches on | **Precision** improves at the language selector. The search box competes more with General in the left pane. | Section hierarchy, row spacing, separators and switch geometry |
| form | Connect to a library, City Library entered, URL focused, library menu behind, no submit | **Precision** improves for Name. The icon outline adds noise. Dark Connect text loses contrast. | Existing focus glow, button placement, scrim behaviour and dialog size |
| menu | Page actions open, no submenu | **Legibility** improves for Move to trash, especially in dark mode. House corners crowd the end rows. | Density, shortcuts, shadow and borderless actions |
| palette | Empty query, Field notes selected, Reading room current | **Legibility** improves for group labels. The dark prompt is worse and the two blue rows still compete. | Search order, row highlights, current marker and divider |
| violet | Same document with Violet and full-accent sidebar | **Continuity** holds across the switch. No sidebar improvement. The checked box gains definition in dark mode while the empty edges recede. | Violet primary, sheet ink, rail, wash and veil |

### Contrast at rest

Each number is a ratio to 1. Columns in each group run **Today / OpenBook / House**. The spec reads computed colours on the pictured elements, composites transparent layers over their solid ancestors on an sRGB canvas and compares linear relative luminance. Each PNG has a JSON sidecar with the sampled RGB pairs. These are design checks against 4.5 for ordinary text and 3 for identifying edges. They cover the listed states only.

| Scene and sample | Light | Dark |
| --- | --- | --- |
| Document and Violet · paragraph | 12.91 / 17.22 / 16.20 | 10.55 / 17.78 / 17.78 |
| Document · selected label and rail on wash | 3.46 / 5.14 / 5.09 | 4.44 / 5.77 / 5.83 |
| Document and Violet · empty checkbox edge | 12.91 / 3.78 / 3.57 | 10.55 / 4.23 / 4.25 |
| Document · checked fill on page | 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 4.99 |
| Settings · English | 12.91 / 17.22 / 16.20 | 10.55 / 17.78 / 17.78 |
| Settings · select edge | 1.33 / 3.78 / 3.57 | 1.60 / 4.23 / 4.25 |
| Settings · on switch against row | 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 4.99 |
| Form · name value | 12.91 / 17.22 / 16.20 | 10.55 / 17.78 / 17.78 |
| Form · unfocused input edge | 1.33 / 3.78 / 3.57 | 1.60 / 4.23 / 4.25 |
| Form · Connect label on button | 4.58 / 4.58 / 5.92 | 6.33 / 5.38 / 5.13 |
| Form · button fill on dialog | 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 4.99 |
| Menu · first action | 12.91 / 17.22 / 17.22 | 9.40 / 14.77 / 14.67 |
| Menu · Move to trash | 4.36 / 4.80 / 4.80 | 3.10 / 5.87 / 5.82 |
| Menu · panel hairline | 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.39 |
| Palette · search hint | 5.01 / 5.37 / 5.34 | 4.91 / 4.60 / 4.64 |
| Palette · group heading | 5.01 / 7.20 / 7.14 | 4.91 / 6.54 / 6.53 |
| Palette · search divider | 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.39 |
| Violet · selected label and rail | 7.36 / 7.36 / 7.36 | 8.08 / 8.08 / 8.08 |
| Violet · checked fill on page | 5.67 / 5.67 / 5.33 | 2.70 / 3.16 / 3.16 |

Menu items and the palette search have no enclosing control strokes. Their nearest lines are structural hairlines against the inside surface. They stay below 3 in every version and must never be the only way to recognise a control. Today's default selected text and destructive action miss 4.5 in both schemes. Today's Violet checked fill misses 3 in dark. The new dark prompt has little margin.

**Known upstream at 54acb93.** Able has reported insufficient text contrast on some hover, press and selection combinations involving accent-text, link, secondary-label, status text colours, fill-hover, fill-pressed and accent-subtle. The measured selected label and palette heading in both previews clear 4.5 in the captured states. The table does not exercise every interaction state. Keep the generated values intact and rerun the comparison on the next revision. The Today failures above predate Able.

## Running it

Use Node 24 in the OpenBook worktree. Point DESIGN at the built `packages/design` directory from Able commit 54acb93, or its `dist` directory. The revision argument records provenance supplied by the caller. The generator imports the local build only. No registry, lockfile, Able stylesheet or runtime package is involved.

```sh
node scripts/generate-able-tokens.mjs "$DESIGN" 54acb93
git diff --exit-code -- packages/ui/src/lib/ableTokens.gen.ts
```

In the running app set `document.documentElement.dataset.ads = 'openbook'` or `'house'`. Remove it with `delete document.documentElement.dataset.ads`. No preference or sync field is created. ThemeProvider follows the same resolved mode that sets `.dark`, watches the attribute and listens for increased contrast. The app owns the choice even when the OS scheme disagrees.

For a refresh, pass the new source SHA in the generator command above. With Playwright Chromium installed, set ADS1_DIR to a fresh writable directory outside git. Run this [capture command](../../scripts/capture-able-comparison.mjs) from the repo root.

```sh
node scripts/capture-able-comparison.mjs "$ADS1_DIR"
```

It rebuilds the workspace libraries, runs the spec and writes the PNGs, JSON sidecars, offline comparison, `kits.txt` provenance and `contrast.md` table. The judgements in this document refer to 54acb93. Compare fresh results before carrying them forward.

For a baseline or a diagnostic run against **already built** libraries, the underlying spec command is

```sh
WATCHPACK_POLLING=true CI=1 SINGLE_PROCESS=1 OPENBOOK_WEB_PORT=3741 ADS1_DIR="$ADS1_DIR" \
  pnpm --filter @book.dev/web exec playwright test able-comparison.spec.ts \
  --grep 'Able comparison' --workers=1 --retries=0 --reporter=list
```

The spec emits `{scene}-{light,dark}-{today,openbook,house}.{png,json}`. For a clean baseline copy just this spec into 5123ca83 and add `ADS1_BASELINE=1` to write the separate `before` series. Use the same Playwright build, machine and fonts.

## Bridge contract

[The generator](../../scripts/generate-able-tokens.mjs) is the single kit definition. [The generated file](../../packages/ui/src/lib/ableTokens.gen.ts) records both inputs and the revision. Both are friendly, product and explicitly flat. The house uses the remaining defaults. OpenBook sets #1c79c4, radius 6, neutral hue 75, chroma 0.006, contrast 0.5, height 36, speed 1.25, crisp web emphasis and a 2px focus ring.

The generator resolves `buildTokens` web variables for light and dark, then repeats with `highContrastVars` overlaid. It accepts hex or paired hex in `light-dark()` and rejects unknown colour syntax. It flattens translucent fills once over the kit window so consumers can still write `hsl(var(--primary) / 0.1)`. Scrim alone carries alpha. On paper, tinted sheets and custom page colours the flattened fills approximate their appearance over the original window. The app imports HSL channels and rem radii only.

| Able source, omitting `--able-color-` | OpenBook destination and policy |
| --- | --- |
| window-background, control-background | `--background` gets the window except OpenBook light uses the white control surface. `--card` gets control. Page background overrides still win. |
| sidebar-background | `--desk` except for OpenBook's warm light desk. Tinted `--sheet-1` follows sidebar lightness with the original second-sheet delta, except OpenBook light retains its pale accent treatment. |
| elevated-background, scrim | `--popover`, `--scrim`. OpenBook dialogs using background still use the page surface. Blur remains independent. |
| label | `--foreground` and the foregrounds for card, popover, secondary and accent |
| secondary-label, placeholder | `--muted-foreground`, `--muted-foreground-strong` and `--placeholder-foreground`. The two muted levels converge. |
| fill-hover, fill-pressed | `--muted` and `--secondary` use hover. `--accent` is the neutral pressed fill. Interactive hover still tints with primary. |
| accent, on-accent, focus-ring | `--primary` and `--brand`, their foregrounds and `--ring` on the default theme. Named accents retain all their pairs. |
| accent-subtle, on-accent-subtle | Default `--brand-subtle`, selection wash and selected ink/rail. Strong wash mixes in 5% primary. The old 15% wash put house selection ink below 4.5. Full chrome remaps locally. |
| danger, on-danger | `--destructive`, `--destructive-foreground`. Keep status, tag and chart palettes independent. |
| control-border, border | `--input` for controls. The OpenBook kit keeps its own `--border` for panels and separators. House takes Able border. [App-only field rules](../../packages/ui/src/lib/ableFields.css) bring editor fields and unchecked boxes along, keeping checked, invalid and focus treatments. |
| `--able-radius-control` | `--radius-md`, 6px OpenBook and 10px house at 16px root. House also maps control to base and small, large, xl to sm, lg, xl. OpenBook leaves those roles at 8, 4, 8, 12px respectively. |

[The bridge](../../packages/ui/src/lib/ableAppearance.ts) supplies a base before [composition](../../packages/ui/src/lib/themes.ts). Grey themes still choose warm, cool or zero saturation. Other themes use kit hues, with secondary ink providing a tint for rounded-to-grey fills. Interface and control intensity retain their separate multipliers and floors. Full-accent sheets keep named lightness and ink exceptions, the dark blend, veil and local chrome remap. Swatches use the same base. Page overrides merge over global settings and rebind Tailwind colour aliases and hover on the page wrapper. This prevents inherited root aliases from masking a local primary. Portalled app chrome follows the root. The preview never becomes document data.

## Differences to carry through migration

The [design system manifest](./design-system-manifest-2026-10.md) and [spacing manifest](./spacing-manifest-2026-08.md) remain the app contract. Measurements below use the built 54acb93 tokens at a 16px root.

| Area | Difference and recommendation |
| --- | --- |
| Surface hierarchy | Able's grey window sits behind white controls. OpenBook puts white paper on a warm desk and distinguishes pages, two sidebar sheets and portals. Keep the paper exception and local sheet composition. Ask for a content surface independent of control fill. |
| Semantic colour | Able separates accent ink, action fill, selection and hover pairs. OpenBook uses primary and destructive as both ink and fill, calls a neutral fill accent and uses translucent washes. Retain the paired selection fix. Introduce separate link, danger-text and interactive surface roles before swapping every primary usage. Preserve the editor selection wash and explicit status glyphs. |
| Edges and focus | Keep panel hairlines independent from field identification. OpenBook clickable focus is a 2px ring with 2px offset, while fields keep a flush 3px glow and coloured border. The house ring is 3px with 2px offset. Apply focus colour only, including in house previews. Check native boxes in forced colours. |
| Shape | Able scales from 6 to 3/6/12/18px for small/control/large/xl. Keep OpenBook's 4/6/8/12px. Changing base radius to 6 would shrink the computed medium again. House displays 5/10/20/30px for comparison. Keep window corners and pills separate. |
| Density and targets | Both kits emit heights 29/36/43px, a 36px row, 24px hit target, row insets 12 × 8 and 15px horizontal button padding. Keep 28/36px and the 4px grid with dense 10 × 6, panel 12 × 8 and menu 8 × 6 recipes where used. Preserve legacy 24/32 aliases during migration, including the 32px icon picker. Check hit area overlap in narrow tree rows before adding hit slop. |
| Type and labels | Product body is 15px system sans. Keep app-only InterVariable, 16/24 reading text and 14/12 UI hierarchy. Friendly uses natural case but 0.0022em label tracking. Keep sentence case and normal tracking on eyebrow labels. Preserve shortcut glyph handling. Never ship the app face or a font reset into documents or the viewer. |
| Time and easing | Speed 1.25 yields 80/160/280ms. House yields 100/200/350ms with emphasis overshoot. Crisp removes that overshoot. Retain 80/160/240ms CSS, OpenBook curves and the separate interruptible chrome springs (seconds/bounce 0.08/0, 0.16/0, 0.24/0.12). Exits take the quicker tier, using the existing spring exit tweens 60/120/160ms and existing CSS fade rules. Keep reduced motion, including instant hover placement. |
| Press and depth | Both inputs explicitly request flat because this build defaults to pop. Friendly scales to 0.97 in this build, with 0.985 planned. Keep colour-only presses, existing hover and shadow recipes, and existing overlay entry scale. No dependencies on relief, corner, press tokens or Able component selectors. |
| Stacking and state | Able uses sticky/header/progress 10/20/30, overlays 1000 in DOM order and toast 1100. OpenBook needs overlay/drawer/menu/submenu/lightbox/toast 40/45/50/55/60/100 plus local layers. Keep the app stack. Map React Aria state attributes to existing focused, disabled, selected and invalid behaviours in adapters. Portals need explicit theme scope. |
| Styles and distribution | Only colour and radius are needed here. Space, text, duration, ease and layer are stable candidates with the exceptions above. If any future page loads Able styles, put `@layer theme, base, able, components, utilities;` **first**, before either stylesheet. Keep core block utilities within the export mirror. Camel-case generated keys avoid Tailwind discovering unintended utilities in data. |
| User choices | Able describes a resolved kit. OpenBook stores partial page overrides, named accents, neutral intensity, background, data colours, sidebar and blur independently. Keep the application model, including system mode and local overrides. Increased contrast selects the generated alternative but cannot guarantee every custom combination. |

## Primitive inventory

The left column covers [components/ui](../../packages/ui/src/components/ui). The right column records work required to keep current callers and interaction behaviour. Able names refer to its React exports at the pinned revision.

| OpenBook | Able candidate and gain | Cost or reason to keep OpenBook |
| --- | --- | --- |
| badge | Badge adds tones and glyphs | Span replaces div. Map outline, variant and prop forwarding. |
| button | Button and ButtonLink offer pending, press cancellation and icon slots | Preserve native submit, refs and click semantics. Split links and Radix `asChild` callers explicitly. |
| icon-button | Button with iconOnly unifies naming and pending state | Preserve muted ghost, colour press, Slot and the 20/24/28px exceptions. |
| label | FieldLabel integrates necessity indication | Keep standalone htmlFor, refs and peer-disabled styling. |
| input | TextField, SearchField and TextArea offer linked errors, description, prefix/suffix and multiline support | A composite field changes input refs, native event payloads, file types and dense sizing. Expose the inner input first. |
| switch | Switch and SettingList integrate label and description | Translate checked events, Radix state and form hooks. Preserve 36 × 20 track and 16px thumb. |
| select | Select, ListBox and optional ComboBox add collection semantics and search | Adapt option/optgroup, type-ahead, synthetic target/currentTarget, unstyled triggers, refs and matched width. This is an overlay too. |
| empty-state | EmptyState adds a heading and action slot | Restore role=status, hint and the compact overlay versus centred panel layouts. |
| skeleton | Skeleton adds hidden decorative text, avatar and block shapes | Span replaces the div. Retain exact reserved space, shimmer and reduced motion. |
| tooltip | Tooltip and TooltipTrigger provide trigger association and placement | Check delay provider, disabled targets, focus, touch, Radix Slot and portal scope. |
| info-tip | Tooltip plus icon-only Button can share semantics | Keep translated accessible name, pre-line text, width cap and small focusable trigger. |
| popover | Popover provides placement and kit scope | Replace custom anchor, collision variables, autofocus hooks, outside interaction and nested dismissal together. |
| dropdown-menu | MenuTrigger, Popover, Menu, MenuItem and SubmenuTrigger add typed collections, description and danger tone | Translate checked/radio selection keys, keep-open actions, shortcuts, trigger refs, hover and nested motion. |
| context-menu | Menu can share action rows | No equivalent context trigger here. Preserve pointer anchoring, keyboard invocation, long press and return focus. |
| menu-components | MenuItem and MenuSeparator can share a typed action model | Keep one item list for context and dropdown, width constants and destructive treatment. Adapt onSelect and checked props. |
| menu-density | Space and row tokens offer common insets | No equivalent per-tree compact/comfortable context. Retain provider across nested portals. |
| dialog | Dialog, AlertDialog and Sheet offer safe initial cancel focus and action roles | Built-in actions close. Use custom children for validation and async errors. Preserve controlled state, sizing, blur and return focus. |
| command | CommandPalette adds cancellable async search and recents | Owns a document Cmd/Ctrl-K listener. Keep one shortcut owner, cmdk ranking, rich results, current marker and groups until parity. |
| overlay-motion | Duration and ease can express basic transitions | No matching lifecycle helper. Keep anchor-relative entry, bounded properties, quicker exits and select dismissal exceptions. |
| fluid-hover | Per-item hover provides state on each row | No persistent moving object. Retain spring, geometry tracking, focus and reduced-motion jumps. |
| kbd | MenuItem.shortcut adds a display slot | Retain platform formatting, hydration safety, held-modifier reveal, reserved width and tooltip. |
| navigation-menu | Link or Tabs can cover simple destinations or switching panels | Neither provides Radix's linked trigger, shared viewport and indicator. Retain the composite. |
| scroll-area | No direct counterpart | Keep the viewport layout fix, thumb, corner, orientation and forwarded refs. |
| markdown | Text, Heading and Link could style individual nodes | Keep streaming partial Markdown parsing, code and literal fallback. Typography primitives supply no parser. |
| toast | Toast and ToastQueue offer focus navigation, status and announcements | React Aria APIs here are unstable. Actions persist indefinitely. Preserve singleton calls, permanent region, pause on hover/focus and seven-second Undo policy pending a decision. |
| tree | Tree adds lazy children and keyboard reorder | Only before/after drops. Preserve nesting, expanded ancestors, page icons, badges, context actions and trailing controls. |

Checkbox lives outside this primitive directory. Able Checkbox and CheckboxGroup would add group validation. Editor todos still need native check state, undo and the export mirror. Keep that boundary.

## Migration order

1. **Compare and lock the visual contract.** Keep the flag off. Agree on borders, paper, selection and dark reading contrast. Add the owner-approved roles to app adapters and keep these renders as references. Recheck focus, disabled, invalid, pending, forced colours, zoom, RTL and keyboard-only operation before enabling.
2. **Migrate standalone controls.** Start with decorative badge and skeleton, then button, icon button, label, text field and switch behind existing signatures. Test keyboard submission, native refs, names and form errors. Keep editor inputs and selection controls with popups separate.
3. **Move whole overlay flows.** Trial an isolated tooltip then a standalone popover, followed by one complete menu and its submenus. Move a dialog together with all its internal menus and selects. Cover command palette, context menus and toasts separately. Do not nest React Aria and Radix in either direction without a dedicated compatibility test. Check Escape one layer at a time, outside press, pointer capture, focus return, inert siblings, scroll locking, stacking, portal colours and rapid reopen. Keep any mixed flow entirely on Radix until it passes.
4. **Change appearance last.** Compare persisted settings, old documents, reset and sync, OS changes, every accent and neutral family, both sidebars, page overrides, presentation and data colours. Verify app-off, export and viewer parity before removing aliases. Treat tree navigation and document rendering as separate projects.

## Feedback for Able, with reproductions

Use the built package root for DESIGN here. This reads the exact inputs from the generated header and works without a package install.

```sh
node --input-type=module - "$DESIGN/dist/index.js" <<'NODE'
import {readFileSync} from 'node:fs'
const {createKit, buildTokens, engine} = await import(process.argv[2])
const header = readFileSync('packages/ui/src/lib/ableTokens.gen.ts', 'utf8').split('\n')
for (const line of header.slice(1, 3)) {
  const {theme, vars} = buildTokens(createKit(JSON.parse(line.slice(line.indexOf('{')))))
  for (const [key, value] of Object.entries(vars)) {
    if (/radius-|duration-|control-height-|label-tracking|window-background|control-background/.test(key))
      console.log(key, value)
  }
  for (const scheme of ['light', 'dark']) {
    const p = engine.resolveColors(theme, scheme, true)
    console.log(scheme, p.controlBorder, vars['--able-color-control-border'],
      engine.contrastRatio(engine.parseHex(p.onAccent), engine.parseHex(p.accent)))
  }
  for (const scheme of ['light', 'dark']) {
    const read = key => {
      const value = vars['--able-color-' + key]
      const pair = /^light-dark\((#\w+),\s*(#\w+)\)$/.exec(value)
      return engine.parseHex(pair ? pair[scheme === 'light' ? 1 : 2] : value)
    }
    for (const [surface, fill, ink] of [
      ['window', 'fill-hover', 'danger-text'],
      ['window', 'fill-pressed', 'link'],
      ['elevated', 'accent-subtle', 'link'],
    ]) {
      const base = engine.composite(read(surface + '-background'), read('window-background'))
      const bg = engine.composite(read(fill), base)
      console.log(scheme, surface, fill, ink, engine.contrastRatio(engine.composite(read(ink), bg), bg))
    }
  }
}
NODE
```

- **Known upstream state contrast** — The last loop probes standard Able web tokens directly, independently of OpenBook's rendered controls. In the OpenBook kit, light danger-text over fill-hover on the window measures 4.494. Link over fill-pressed on the window measures 4.08 light and 3.77 dark. Link over accent-subtle on a dark elevated surface measures 3.45. The same dark pairs in house measure 3.80 and 3.50. Recheck these combinations after the planned upstream fix. No local correction to the source colours.
- **Independent radii** — At radius 6, large and xl resolve to 0.75 and 1.125rem. Allow menu and dialog to resolve to 0.5 and 0.75rem independently. Already requested upstream.
- **Explicit size and time steps** — With height 36 and speed 1.25, small is 1.8125rem and long is 280ms. Expose 1.75rem and 240ms overrides without perturbing the matching regular, short and medium values. Expose a normal tracking option for the 0.0022em friendly labels.
- **Paper role** — Compare light window and control in the first kit. Only control is white. Model paper separately so content can sit above a warm desk while controls remain independently themeable.
- **Resolved web palette** — The engine returns undefined for controlBorder while the web variable is a light-dark pair. Expose the complete derived web colour set per scheme and contrast so adapters can consume it without parsing CSS.
- **Increased contrast** — The high-contrast onAccent/accent pair gives 4.58 and 5.38 for OpenBook, 5.92 and 5.13 for house. Clarify whether the 7 target for body text should include solid button labels. I'd solve both fill and ink together in increased contrast if it does.
- **Overlay interoperability** — A test request, not a confirmed defect. Open a React Aria Select in a Radix dialog, choose by keyboard, reopen and press Escape twice. Repeat with the libraries reversed and test an outside click. Check one dismissal per step, scroll unlock, visible focus returned to the opener and usable portal content. Publish the supported boundaries before mixed adoption.

## Evidence with the bridge off

**App.** Captured 12 reference frames on the original UI from 5123ca83 and compared them to the 12 Today frames. All seven sampled root values matched in every pair. Eight pairs were pixel-identical. Of 13,209,600 pixels, 88 changed, confined to rounded edges. Light document had 3 and light Settings 17 with at most one channel level of difference. The light and dark forms had 28 and 40 respectively near the field corners, with maximum deltas of 15 and 13 out of 255. I saw no layout, content or visible style change.

Repeating the same off build gave 77 different pixels against Today, including the same 28 light form pixels. This is consistent with raster variation. The 40 dark form pixels still differed from the original on repeat, so a small residual remains. See `off-comparison.txt` for coordinates and `repeat-off/` for the second run. The [theme tests](../../packages/ui/src/lib/__tests__/ableAppearance.test.tsx) also check restoring the complete root inline style after live kit and scheme switches, plus both sidebars, all named themes, intensities and page overrides.

**Export and viewer.** Built the UI and standalone viewer before and after. An early generator emitted kebab-case keys that made Tailwind include an extra utility in the viewer. Camel-case keys eliminated the difference. The final bundle and stylesheet match byte for byte. For HTML, the fixture creates fresh document IDs, so `fixed.test.ts` saves the parity page and site inputs once in `input.json` and passes identical data and metadata to both builds. Both pairs pass `cmp`. The captures directory contains the four HTML files and `fixed-exports.sha256`. Run `shasum -a 256 -c fixed-exports.sha256` there and check `app-assets.sha256` from the built worktree.

| Artefact | Shared SHA-256 |
| --- | --- |
| Standalone viewer JS | `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4` |
| UI dist/style.css | `21e966f7663412c7294bfb94610e63285770c47a019137e2d3df2e679eb4c6ef` |
| Exported page | `4e82e6090fc6e93f8d269bb685db97f6d168f0f7b4dbb3e9120139def8295480` |
| Exported site | `d5083a260cdd5fb57b73ee571bd606309926f665616f5de33ef49893ba1a6311` |
