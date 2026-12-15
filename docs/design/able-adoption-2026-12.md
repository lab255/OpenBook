# Able in OpenBook · December 2026

**Recommend Mix.** Take the OpenBook kit in light mode. Keep today's dark page, sidebar, text and button colours. In dark mode bring over the field edges, danger ink and an adjusted default-blue page selection. The document stays at 10.545:1 for reading, the selected title clears 4.5:1 and the wash is slightly more visible than today. Keep the bridge off until the owner chooses.

## What to look at

Open **comparison.html** in the accompanying `ads1-captures` directory. It starts on the recommended dark Mix. Press **1** for Today, **2** for OpenBook kit, **3** for Mix, **4** for Able house, or **5** for all four. D switches schemes. Click a frame for actual pixels. Escape returns to the comparison.

- **Start with Document.** Compare Mix with Today for the selection, then with the full kit for the glare from long paragraphs. In default light mode the area surrounding the white page is cool blue-grey (#f1f5f9). The warm neutral settings in the kit describe a different layer.
- **Check Profile controls.** I recommend strong edges for inputs, selects and checkboxes, quiet outlines on actions and pickers, and a hollow neutral track with the thumb at left for off. It avoids a filled grey pill that could read as active. The thin stroke makes the switch look lighter than the solid on state. The owner should approve the new field edges and off track before rollout.
- **Look at Teal before judging accents.** The selected-page fix applies **only to the default accent** on the standard sidebar. Teal's filled action has poor label contrast in both schemes. Changing the ink on named accents needs a separate owner decision. Violet tests the full-colour sidebar only.

### Two dark regressions fixed after the first review

1. The first dark OpenBook kit used the muted fill between menu groups. The line dropped from about 1.07:1 to 1.03:1 and almost disappeared. The new menu uses the panel border in all previews. The line stays subordinate to the actions.
2. Reset became bright coral with black text, drawing more attention than anything else in Settings. The fill jumped from 3.48:1 to 7.06:1 against the panel. Dark previews now keep today's red fill with white type. Coral remains useful as the text of Move to trash. The full kit's darker background still makes the same red look stronger than in Mix.

## Rendered review

All 64 frames come from the real OpenBook app in Chromium. The [spec](../../packages/web/e2e/able-comparison.spec.ts) fixes the desktop shell at 1280 × 860, page data, mouse position, fonts and reduced motion. The controls scene is a capture-only composition of Profile with General's real spellcheck toggle. The other scenes use the standard layouts. The spec reopens overlays after switching because FluidHover measures corner geometry on entry. A live switch with a popup already open can leave its previous hover shape until re-entry. Stills cannot establish immediacy.

| Scene and fixed state | Mix compared with Today | Deliberately retained and remaining drawbacks |
| --- | --- | --- |
| Document · Reading room, tinted sidebar, one item done | **Legibility** improves for the selected title. The dark wash stands out at least as well as today. | Same geometry and reading width. Light wash is fainter. The full dark kit makes paragraphs glaring and flattens the page against the sidebar. |
| Settings · General, English, both switches on | **Precision** improves at Language. Dark Reset keeps its existing weight. | Same row spacing and switch dimensions. The stronger light search box competes with General. |
| Profile controls · Upload image, avatar picker, empty Name and spellcheck off | **Precision** improves. Name looks editable and the off track has a distinct outline. | Same controls and focus rings. Upload and the picker deliberately keep quieter strokes. The off thumb has little clearance against the outline. |
| Form · Connect to a library, City Library, URL focused, menu behind | **Forgiveness** improves because Name is easier to find before clicking. | Same focus glow, icon and action positions. The full dark kit lowers Connect label contrast, though it still passes. Mix preserves it. |
| Menu · Page actions, no submenu | **Legibility** improves for Move to trash and group boundaries. | Density, shortcuts and shadows remain. House corners crowd the first and last rows. |
| Palette · empty search, Field notes selected, Reading room current | **Legibility** improves for light group headings. No dark improvement in Mix. | Same order and highlights. The two blue rows still compete. The full dark kit weakens the prompt. |
| Violet · Reading room with full-colour sidebar | **Continuity** holds. No improvement to the sidebar. | The rail, ink and sheet veil remain unchanged. The checked box in dark Mix still misses 3:1. |
| Teal · Library visits, count 12, standard sidebar, Add a reader | **Precision** improves on the number field. No improvement to action label contrast. | Retains the user's accent and foreground. Light selected text and both button labels remain weak. |

### Contrast at rest

Each cell shows **Today / OpenBook / Mix / House** as ratios to 1. The spec composites computed colours over the pictured surfaces on an sRGB canvas and compares linear relative luminance. The PNG sidecars include RGB pairs. `contrast.md` has all probes to three decimals. Use 4.5 for ordinary text and 3 for identifying edges. The menu divider and palette rule are structural lines. Neither is a control boundary.

| Scene and sample | Light | Dark |
| --- | --- | --- |
| Document · Body | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Document · Selected text and rail | 3.46 / 5.14 / 5.14 / 5.09 | 4.44 / 5.77 / 4.59 / 5.83 |
| Document · Selection wash on sidebar | 1.21 / 1.13 / 1.13 / 1.07 | 1.27 / 1.35 / 1.30 / 1.33 |
| Document · Empty checkbox | 12.91 / 3.78 / 3.78 / 3.57 | 10.54 / 4.23 / 3.60 / 4.25 |
| Document · Checked fill | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Settings · English | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Settings · Select edge | 1.33 / 3.78 / 3.78 / 3.57 | 1.60 / 4.23 / 3.60 / 4.25 |
| Settings · On track | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Settings · Reset label | 4.36 / 4.80 / 4.80 / 4.80 | 4.63 / 4.63 / 4.63 / 4.63 |
| Settings · Reset fill | 4.36 / 4.80 / 4.80 / 4.51 | 3.48 / 4.08 / 3.48 / 4.08 |
| Controls · Upload label | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Controls · Outline button edge | 1.33 / 1.33 / 1.33 / 1.25 | 1.60 / 1.88 / 1.60 / 1.88 |
| Controls · Picker edge | 1.33 / 1.33 / 1.33 / 1.25 | 1.60 / 1.88 / 1.60 / 1.88 |
| Controls · Name edge | 1.33 / 3.78 / 3.78 / 3.57 | 1.60 / 4.23 / 3.60 / 4.25 |
| Controls · Off track | 1.33 / 3.36 / 3.36 / 3.16 | 1.60 / 4.40 / 3.75 / 4.40 |
| Form · Name value | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Form · Name edge | 1.33 / 3.78 / 3.78 / 3.57 | 1.60 / 4.23 / 3.60 / 4.25 |
| Form · Connect label | 4.58 / 4.58 / 4.58 / 5.92 | 6.33 / 5.38 / 6.33 / 5.13 |
| Form · Button fill | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Menu · Action text | 12.91 / 17.22 / 17.22 / 17.22 | 9.40 / 14.77 / 9.40 / 14.66 |
| Menu · Move to trash | 4.36 / 4.80 / 4.80 / 4.80 | 3.10 / 5.87 / 5.37 / 5.82 |
| Menu · Group divider | 1.09 / 1.25 / 1.25 / 1.56 | 1.07 / 1.34 / 1.22 / 1.39 |
| Menu · Panel line | 1.25 / 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.22 / 1.39 |
| Palette · Search hint | 5.01 / 5.37 / 5.37 / 5.34 | 4.91 / 4.60 / 4.91 / 4.63 |
| Palette · Group heading | 5.01 / 7.20 / 7.20 / 7.14 | 4.91 / 6.54 / 4.91 / 6.53 |
| Palette · Search divider | 1.25 / 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.22 / 1.39 |
| Violet · Selected text and rail | 7.36 / 7.36 / 7.36 / 7.36 | 8.07 / 8.07 / 8.07 / 8.07 |
| Violet · Selection wash | 1.30 / 1.30 / 1.30 / 1.30 | 1.48 / 1.48 / 1.48 / 1.48 |
| Violet · Checked fill | 5.67 / 5.67 / 5.67 / 5.33 | 2.70 / 3.16 / 2.70 / 3.16 |
| Teal · Selected text and rail | 2.42 / 2.42 / 2.42 / 2.31 | 5.32 / 7.25 / 5.32 / 7.25 |
| Teal · Selection wash | 1.16 / 1.16 / 1.16 / 1.15 | 1.32 / 1.26 / 1.32 / 1.26 |
| Teal · Add a reader label | 2.98 / 2.98 / 2.98 / 2.98 | 2.12 / 2.12 / 2.12 / 2.12 |
| Teal · Action fill | 2.98 / 2.98 / 2.98 / 2.81 | 7.59 / 8.90 / 7.59 / 8.90 |
| Teal · Number field edge | 1.25 / 3.78 / 3.78 / 3.80 | 1.24 / 3.90 / 3.26 / 3.93 |

Menu items and the palette search have no enclosing control strokes. Their nearest lines are structural hairlines against the inside surface. They stay below 3 in every version and must never be the only way to recognise a control. Today's default selected text and destructive action miss 4.5 in both schemes. Today's Violet checked fill misses 3 in dark. The full dark kit prompt has little margin. Mix keeps today’s dark prompt.

**Known upstream at 54acb93.** Able has reported insufficient text contrast on some hover, press and selection combinations involving accent-text, link, secondary-label, status text colours, fill-hover, fill-pressed and accent-subtle. The default selected label and the palette heading clear 4.5 in all three previews. Teal has different ink and fails on the light selected row. The table does not exercise every interaction state. Keep the generated values intact and rerun the comparison on the next revision. The Today failures above predate Able.

## Running it

Use Node 24, with DESIGN pointing to the built `packages/design` directory or its `dist`. The [generator](../../scripts/generate-able-tokens.mjs) checks for an entry point and checks the approved revision and SHA-256 before importing any code. It hashes sorted relative JS paths with forward slashes, each followed by NUL and the binary SHA-256 of that file. The supplied archive has no git history. This identifies the approved build, without independently proving its source history.

```sh
node scripts/generate-able-tokens.mjs "$DESIGN" 54acb93
```

For the next reviewed build, verify its provenance, then replace the revision and digest together in `approved` in one edit. Pass that revision when regenerating. A digest mismatch reports the computed value. Review both generated files. Run `node --test scripts/generate-able-tokens.test.mjs` to exercise the rejection paths.

Set `document.documentElement.dataset.ads = 'mix'` or use `'openbook'` for the full palette. Remove it with `delete document.documentElement.dataset.ads`. No preference or sync field is created. ThemeProvider follows the same resolved scheme that sets `.dark`, observes the attribute and listens for increased contrast. House is available as `'house'` only in a development UI build or a capture build. A dev shell consuming an ordinary prebuilt UI also needs the capture build to show House.

With Playwright Chromium installed, set ADS1_DIR to a writable directory outside git. Run the [capture command](../../scripts/capture-able-comparison.mjs) from the repo root.

```sh
node scripts/capture-able-comparison.mjs "$ADS1_DIR"
```

It builds the libraries with `VITE_ADS_CAPTURE=1`, renders the scenes and restores the production UI build on exit. It writes `{scene}-{light,dark}-{today,openbook,mix,house}.{png,json}`, the offline comparison, `kits.txt` and `contrast.md`. The judgements here refer to 54acb93. Review them again on refresh.

For a diagnostic run against libraries already built with the capture flag, use

```sh
WATCHPACK_POLLING=true CI=1 SINGLE_PROCESS=1 OPENBOOK_WEB_PORT=3741 ADS1_DIR="$ADS1_DIR" \
  pnpm --filter @book.dev/web exec playwright test able-comparison.spec.ts \
  --grep 'Able comparison' --workers=1 --retries=0 --reporter=list
```

For the separate `before` series, use the UI at 5123ca83 with only the capture fixture in `components/settings/ProfileSettings.tsx` copied across. Build it with `VITE_ADS_CAPTURE=1 pnpm --filter @book.dev/ui exec vite build` after building dependencies. Run the same spec with `ADS1_BASELINE=1` against those libraries. Match the browser, fonts and machine.

## Bridge contract

[The generator](../../scripts/generate-able-tokens.mjs) is the single kit definition. The generated [OpenBook](../../packages/ui/src/lib/ableTokens.gen.ts) and [House](../../packages/ui/src/lib/ableHouse.gen.ts) files record both inputs, the approved revision and the build digest. Both are friendly, product and explicitly flat. The house uses the remaining defaults. OpenBook sets #1c79c4, radius 6, neutral hue 75, chroma 0.006, contrast 0.5, height 36, speed 1.25, crisp web emphasis and a 2px focus ring.

The generator resolves `buildTokens` web variables for light and dark, then repeats with `highContrastVars` overlaid. It accepts hex or paired hex in `light-dark()` and rejects unknown colour syntax. It flattens translucent fills once over the kit window so consumers can still write `hsl(var(--primary) / 0.1)`. Scrim alone carries alpha. On paper, tinted sheets and custom page colours the flattened fills approximate their appearance over the original window. The app imports HSL channels and rem radii only.

The table describes the full OpenBook and House previews. Mix uses the OpenBook mapping in light. In dark it starts from today’s palette, including the sheet, page, muted text, placeholder, actions and scrim. Only field edges, danger ink and the default selected row use the kit in normal contrast. The new off track, divider and separation of ink from fill apply to every preview. Increased contrast also takes the kit border.

| Able source, omitting `--able-color-` | OpenBook destination and policy |
| --- | --- |
| window-background, control-background | `--background` gets the window except OpenBook light uses the white control surface. `--card` gets control. Page background overrides still win. |
| sidebar-background | `--desk` and the lightness of tinted `--sheet-1`, preserving the second sheet’s lightness difference. OpenBook light keeps its original desk token and pale accent sheet. That sheet is the visible cool blue-grey surround at the default accent. |
| elevated-background, scrim | `--popover`, `--scrim`. OpenBook dialogs using background still use the page surface. Blur remains independent. |
| label | `--foreground` and the foregrounds for card, popover, secondary and accent |
| secondary-label, placeholder | `--muted-foreground`, `--muted-foreground-strong` and `--placeholder-foreground`. The two muted levels converge. |
| fill-hover, fill-pressed | `--muted` and `--secondary` use hover. `--accent` is the neutral pressed fill. Interactive hover still tints with primary. |
| accent, on-accent, focus-ring | `--primary` and `--brand`, their foregrounds and `--ring` on the default theme. Named accents retain all their pairs. |
| accent-subtle, on-accent-subtle | Default accent only. Map to `--brand-subtle`, selected wash and ink/rail. Strong wash adds 5% primary. In dark Mix, tint the existing sheet with selection ink at 15.5% (16% on hover). An opaque kit wash here would be only about 1.03:1. Full-colour chrome remaps locally. |
| danger, on-danger | `--destructive` is danger ink. Solid destructive actions use `--danger-button` and `--destructive-foreground`, today’s pair in dark and the kit pair in light. Status, tag and chart palettes stay independent. |
| control-border, border | `--input` for fields, selects and empty checkboxes. Panels and menu dividers use `--border`, today’s hairline for OpenBook and Mix, kit border for House or increased contrast. |
| Local outline and switch | `--outline-border` keeps the original input line on outline buttons and pickers. `--switch-off` is neutral at 55% lightness in light mode and 48% in dark, used for the hollow outline and thumb. Increased contrast takes kit border and control-border respectively. |
| `--able-radius-control` | `--radius-md`, 6px OpenBook and 10px house at 16px root. House also maps control to base and small, large, xl to sm, lg, xl. OpenBook leaves those roles at 8, 4, 8, 12px respectively. |

[The React-free policy](../../packages/ui/src/lib/ableBase.ts) resolves the preview into named options before [composition](../../packages/ui/src/lib/themes.ts). [The root adapter](../../packages/ui/src/lib/ableAppearance.ts) owns extra roles and restores the original inline values. [App-only field rules](../../packages/ui/src/lib/ableFields.css) cover live forms, editor widgets, plugin fields and checkboxes. Hover mixes 15% foreground into the field edge for live forms and plugin inputs. Focus, invalid and disabled retain their own treatments.

Grey themes still choose warm, cool or zero saturation. Other themes use kit hues, with secondary ink providing a tint for rounded-to-grey fills. Interface and control intensity retain their separate multipliers and floors. Full-accent sheets keep named lightness and ink exceptions, the dark blend, veil and local chrome remap. Swatches use the same base. Page overrides merge over global settings and rebind Tailwind colour aliases and hover on the page wrapper. This prevents inherited root aliases from masking a local primary. Portalled app chrome follows the root. The preview never becomes document data.

## Differences to carry through migration

The [design system manifest](./design-system-manifest-2026-10.md) and [spacing manifest](./spacing-manifest-2026-08.md) remain the app contract. Measurements below use the built 54acb93 tokens at a 16px root.

| Area | Difference and recommendation |
| --- | --- |
| Surface hierarchy | Able's grey window sits behind white controls. OpenBook puts white paper on a cool blue-grey surround by default and distinguishes pages, two sidebar sheets and portals. Keep the paper exception and local sheet composition. Ask for a content surface independent of control fill. |
| Semantic colour | Able separates accent ink, action fill, selection and hover pairs. OpenBook uses primary and destructive as both ink and fill, calls a neutral fill accent and uses translucent washes. Retain the default selection fix and the split between danger ink and fill. Introduce separate link and interactive surface roles before swapping every primary usage. Preserve the editor selection wash and explicit status glyphs. |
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

1. **Regenerate after Able's upstream contrast fix.** Verify the new build, refresh all eight scenes in both schemes and rerun the state probes. The present comparison is pinned to 54acb93.
2. **Separate the shared roles.** Keep field and outline borders, off track, menu divider, danger ink and fill, and selected-page ink and wash independent. This trial exercises those roles behind the flag.
3. **Ship approved colours through existing OpenBook controls for every accent.** Decide the policy for weak combinations first. Cover reset, sync, system mode, both sidebars, page overrides and data colours. Recheck focus, disabled, invalid, pressed and pending states, zoom, forced colours, screen readers, narrow windows, RTL and dense code, tables and callouts.
4. **Map OpenBook into Able.** Component work from this step onward waits for the npm release of `@able.online/design`. The current bridge only carries Able values into OpenBook. Prove the reverse mapping on one Able button with the preview off, all accents, both modes, page overrides and portals.
5. **Move simple controls.** Start with badge and skeleton, then button, icon button, label and text field behind existing signatures. Verify refs, names, keyboard submission and validation. Wait for approval of the off track before moving Switch.
6. **Move complete overlay flows.** Start with a standalone tooltip or popover, then a whole menu family, then a dialog with its internal selects and menus. Keep each flow on one overlay library. React Aria and Radix nesting is unproven in both directions. Test Escape one level at a time, outside press, focus return, inert siblings, scroll lock, portal colour, stacking and rapid reopen. Treat the palette and toast region separately.
7. **Retire aliases and the preview flag.** Require parity across saved preferences, old documents, app and presentation, and exported HTML and the standalone viewer. Keep page tree navigation and document rendering as separate projects.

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
- **Paper role** — Compare light window and control in the first kit. Only control is white. Model paper separately so content can sit above a tinted sheet while controls remain independently themeable.
- **Resolved web palette** — The engine returns undefined for controlBorder while the web variable is a light-dark pair. Expose the complete derived web colour set per scheme and contrast so adapters can consume it without parsing CSS.
- **Increased contrast** — The high-contrast onAccent/accent pair gives 4.58 and 5.38 for OpenBook, 5.92 and 5.13 for house. Clarify whether the 7 target for body text should include solid button labels. I'd solve both fill and ink together in increased contrast if it does.
- **Overlay interoperability** — This needs interoperability testing. Open a React Aria Select in a Radix dialog, choose by keyboard, reopen and press Escape twice. Repeat with the libraries reversed and test an outside click. Check one dismissal per step, scroll unlock, visible focus returned to the opener and usable portal content. Publish the supported boundaries before mixed adoption.

## Evidence with the bridge off

**App.** Compared with 5123ca83, `composeAppearance` and `appearanceStyle` returned identical results across 9,792 combinations of theme, intensity pair, scheme, sidebar and page background. The [theme tests](../../packages/ui/src/lib/__tests__/ableAppearance.test.tsx) also check full root inline style restoration after switching live.

All 16 reference frames match Today in every recorded root value, colour pair and ratio. The first run caught a fading scrollbar along the right edge in dark Violet. Repeating the entire reference set reproduced that scrollbar on the base. On that repeat, 12 pairs were pixel-identical. Of 17,612,800 pixels, 62 differed by at most two levels out of 255 across dark Controls (7), dark Settings (23), light Teal (30) and dark Violet (2). I saw no visible layout or style change. See `off-comparison.txt` for coordinates and `review-baseline/` for the first run.

**Export and viewer.** Rebuilt the standalone viewer and UI stylesheet on both revisions and compared the bytes. For HTML, the fixture creates fresh document IDs, so `fixed.test.ts` saves the parity page and site inputs once in `input.json` and passes identical data and metadata to both builds. Both HTML pairs pass `cmp`. Run `shasum -a 256 -c fixed-exports.sha256` in the captures directory and check `app-assets.sha256` from the built worktree.

| Artefact | Shared SHA-256 |
| --- | --- |
| Standalone viewer JS | `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4` |
| UI dist/style.css | `21e966f7663412c7294bfb94610e63285770c47a019137e2d3df2e679eb4c6ef` |
| Exported page | `4e82e6090fc6e93f8d269bb685db97f6d168f0f7b4dbb3e9120139def8295480` |
| Exported site | `d5083a260cdd5fb57b73ee571bd606309926f665616f5de33ef49893ba1a6311` |

## Production size and House exclusion

Node 24 production builds, compared with 1e8487d7 on the same machine. Totals sum the bytes of every JS file in the directory and gzip each file separately with Node defaults. The UI and Next outputs overlap. The changes include Mix, the new control roles and guards as well as removal of House.

| Output | Raw bytes before → after | Gzip bytes before → after |
| --- | --- | --- |
| UI dist · 23 files | 6,516,115 → 6,515,096 (−1,019) | 1,933,981 → 1,934,143 (+162) |
| Next static · 59 files | 14,212,965 → 14,211,579 (−1,386) | 4,177,545 → 4,177,866 (+321) |

The dark House accent occurred once in UI and twice in Next static on 1e8487d7. Neither House accent occurs in the new UI, Next client or server JS. The UI also has no quoted house selector. The light OpenBook accent remains in one UI and two Next client files. Reproduce on this revision with the following commands. The final search should return no matches.

```sh
pnpm build:libs
pnpm --filter @book.dev/web run build
rg -l -g '*.js' '223.0435 100% 63.9216%|224.5361 79.5082% 52.1569%' \
  packages/ui/dist packages/web/.next/static packages/web/.next/server
```
