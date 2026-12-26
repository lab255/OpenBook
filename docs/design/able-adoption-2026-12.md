# Able in OpenBook · December 2026

**Owner decisions · 2026-12-22.** Use Mix (`data-ads="mix"`).

- **Field borders.** Keep today's edges at rest and on hover in both schemes. The kit edges felt too strong. OpenBook and House retain them for comparison. With increased contrast, all three previews use the kit borders.
- **Off switch.** Keep the hollow track in Mix for both Settings and the editor.
- **Named accents.** Keep today's accent colours and button text colours, including combinations with weak contrast such as Teal.

Mix takes the OpenBook light colours and keeps today's dark page, sidebar, text and button colours. In dark mode it brings over danger ink and an adjusted default-blue page selection. The document stays at 10.545:1 for reading, the selected title reaches 5.26:1 (5.20:1 hovered) and the wash reaches 1.35:1 against today's sidebar.

## What to look at

Open **comparison.html** in the accompanying `ads-mix-borders-captures` directory. It starts on dark Mix. Press **1** for Today, **2** for OpenBook kit, **3** for Mix, **4** for Able house, or **5** for all four. D switches schemes. Click a frame for actual pixels. Escape returns to the comparison.

- **Start with Document.** Compare Mix with Today for the selection, then with the full kit for the glare from long paragraphs. In default light mode the area surrounding the white page is cool blue-grey (#f1f5f9). The warm neutral settings in the kit describe a different layer.
- **Check General and Profile.** Language and Name keep today's edges. Upload and the avatar picker keep their quiet outlines. The hollow off switch has a neutral track and a thumb at left, with a thinner stroke than the solid on state.
- **Compare Teal with Today.** The Add a reader label stays at 2.98:1 in light and 2.12:1 in dark. The selected-page fix applies **only to the default accent** on the standard sidebar. Violet tests the full-colour sidebar only.

### Two dark regressions fixed after the first review

1. The first dark OpenBook kit used the muted fill between menu groups. The line dropped from about 1.07:1 to 1.03:1 and almost disappeared. The new menu uses the panel border in all previews. The line stays subordinate to the actions.
2. Reset became bright coral with black text, drawing more attention than anything else in Settings. The fill jumped from 3.48:1 to 7.06:1 against the panel. Dark previews now keep today's red fill with white type. Coral remains useful as the text of Move to trash. The full kit's darker background still makes the same red look stronger than in Mix.

## Rendered review

All 64 frames come from the real OpenBook app in Chromium. The [spec](../../packages/web/e2e/able-comparison.spec.ts) fixes the desktop shell at 1280 × 860, page data, mouse position, fonts and reduced motion. The Settings capture shows both switch states in General. The Profile capture shows the avatar picker, Upload and Name. Teal includes an editor toggle. All use standard product screens. The spec reopens overlays after switching because FluidHover measures corner geometry on entry. A live switch with a popup already open can leave its previous hover shape until re-entry. Stills cannot establish immediacy.

| Scene and fixed state | Mix compared with Today | Deliberately retained and remaining drawbacks |
| --- | --- | --- |
| Document · Reading room, tinted sidebar, one item done | **Legibility** improves for the selected title. The dark wash stands out at least as well as today. | Same geometry and reading width. Light wash is fainter. The full dark kit makes paragraphs glaring and flattens the page against the sidebar. |
| Settings · General, English, trash confirmation on, spellcheck off | The off thumb has clear space around it and casts no shadow. Dark Reset keeps its weight. | Same Language and search edges, row spacing and switch dimensions. |
| Profile controls · Upload image, avatar picker, empty Name | The light Upload label has higher contrast. | Name, Upload and the picker retain today's quiet edges and focus treatment. |
| Form · Connect to a library, City Library, URL focused, menu behind | The light Name value has higher contrast. | Same Name edge, focus glow, icon and action positions. Light Connect still fails on hover. Dark House also fails on hover. |
| Menu · Page actions, no submenu | **Legibility** improves for Move to trash and group boundaries. | Density, shortcuts and shadows remain. House corners crowd the first and last rows. |
| Palette · empty search, Field notes selected, Reading room current | **Legibility** improves for light group headings. No dark improvement in Mix. | Same order and highlights. The two blue rows still compete. The full dark kit weakens the prompt. |
| Violet · Reading room with full-colour sidebar | **Continuity** holds. No improvement to the sidebar. | The rail, ink and sheet veil remain unchanged. The checked box in dark Mix still misses 3:1. |
| Teal · Library visits, count 12, standard sidebar, Add a reader, reminder off | The number field keeps today's edge. The off switch gains a hollow track. | Retains the user's accent and foreground. Light selected text and both button labels remain weak. |

### Rendered contrast

Each cell shows **Today / OpenBook / Mix / House** as ratios to 1. The spec composites computed colours over the pictured surfaces on an sRGB canvas and compares linear relative luminance. PNGs show the resting state. The spec also hovers the selected row and trash action, then hovers and presses Connect without submitting. JSON sidecars include the RGB pairs for each measurement. `contrast.md` has all probes to three decimals. Use 4.5 for ordinary text and 3 for identifying edges. The menu divider and palette rule are structural lines. Neither is a control boundary.

| Scene and sample | Light | Dark |
| --- | --- | --- |
| Document · Body | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Document · Selected text and rail | 3.46 / 5.79 / 5.79 / 5.79 | 4.44 / 7.62 / 5.26 / 7.70 |
| Document · Selected text on hover | 3.25 / 5.45 / 5.45 / 5.43 | 4.06 / 7.18 / 5.20 / 7.23 |
| Document · Selection wash on sidebar | 1.21 / 1.13 / 1.13 / 1.07 | 1.27 / 1.22 / 1.35 / 1.21 |
| Document · Empty todo box | 12.91 / 3.78 / 12.91 / 3.57 | 10.54 / 4.23 / 10.54 / 4.25 |
| Document · Checked fill | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Settings · English | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Settings · Select edge | 1.33 / 3.78 / 1.33 / 3.57 | 1.60 / 4.23 / 1.60 / 4.25 |
| Settings · On track | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Settings · Off track | 1.33 / 3.36 / 3.36 / 3.16 | 1.60 / 4.40 / 3.75 / 4.40 |
| Settings · Reset label | 4.36 / 4.80 / 4.80 / 4.80 | 4.63 / 4.63 / 4.63 / 4.63 |
| Settings · Reset fill | 4.36 / 4.80 / 4.80 / 4.51 | 3.48 / 4.08 / 3.48 / 4.08 |
| Controls · Upload label | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Controls · Outline button edge | 1.33 / 1.33 / 1.33 / 1.25 | 1.60 / 1.88 / 1.60 / 1.88 |
| Controls · Picker edge | 1.33 / 1.33 / 1.33 / 1.25 | 1.60 / 1.88 / 1.60 / 1.88 |
| Controls · Name edge | 1.33 / 3.78 / 1.33 / 3.57 | 1.60 / 4.23 / 1.60 / 4.25 |
| Form · Name value | 12.91 / 17.22 / 17.22 / 16.20 | 10.54 / 17.78 / 10.54 / 17.78 |
| Form · Name edge | 1.33 / 3.78 / 1.33 / 3.57 | 1.60 / 4.23 / 1.60 / 4.25 |
| Form · Connect label | 4.58 / 4.58 / 4.58 / 5.92 | 6.33 / 5.38 / 6.33 / 5.13 |
| Form · Connect hover | 3.89 / 3.89 / 3.89 / 4.91 | 5.41 / 4.53 / 5.41 / 4.35 |
| Form · Connect pressed | 5.27 / 5.28 / 5.28 / 6.70 | 6.85 / 6.00 / 6.85 / 5.78 |
| Form · Button fill | 4.58 / 4.58 / 4.58 / 5.57 | 6.14 / 5.23 / 6.14 / 4.99 |
| Menu · Action text | 12.91 / 17.22 / 17.22 / 17.22 | 9.40 / 14.77 / 9.40 / 14.66 |
| Menu · Move to trash | 4.36 / 6.24 / 6.24 / 6.24 | 3.10 / 6.96 / 6.36 / 6.90 |
| Menu · Move to trash on hover | 3.82 / 5.46 / 5.46 / 5.38 | 2.23 / 5.36 / 4.58 / 5.41 |
| Menu · Group divider | 1.09 / 1.25 / 1.25 / 1.56 | 1.07 / 1.34 / 1.22 / 1.39 |
| Menu · Panel line | 1.25 / 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.22 / 1.39 |
| Palette · Search hint | 5.01 / 5.37 / 5.37 / 5.34 | 4.91 / 4.60 / 4.91 / 4.63 |
| Palette · Group heading | 5.01 / 7.20 / 7.20 / 7.34 | 4.91 / 7.50 / 4.91 / 7.49 |
| Palette · Search divider | 1.25 / 1.25 / 1.25 / 1.56 | 1.22 / 1.34 / 1.22 / 1.39 |
| Violet · Selected text and rail | 7.36 / 7.36 / 7.36 / 7.36 | 8.07 / 8.07 / 8.07 / 8.07 |
| Violet · Selection wash | 1.30 / 1.30 / 1.30 / 1.30 | 1.48 / 1.48 / 1.48 / 1.48 |
| Violet · Checked fill | 5.67 / 5.67 / 5.67 / 5.33 | 2.70 / 3.16 / 2.70 / 3.16 |
| Teal · Selected text and rail | 2.42 / 2.42 / 2.42 / 2.31 | 5.32 / 7.25 / 5.32 / 7.25 |
| Teal · Selection wash | 1.16 / 1.16 / 1.16 / 1.15 | 1.32 / 1.26 / 1.32 / 1.26 |
| Teal · Add a reader label | 2.98 / 2.98 / 2.98 / 2.98 | 2.12 / 2.12 / 2.12 / 2.12 |
| Teal · Action fill | 2.98 / 2.98 / 2.98 / 2.81 | 7.59 / 8.90 / 7.59 / 8.90 |
| Teal · Number field edge | 1.25 / 3.78 / 1.25 / 3.80 | 1.24 / 3.90 / 1.24 / 3.93 |
| Teal · Off track | 1.33 / 3.36 / 3.36 / 3.16 | 1.60 / 4.40 / 3.75 / 4.40 |

**Field edges.** Standard Mix matches Today. The Language select, both Name inputs and the Teal stepper stay below the 3:1 reference for identifying controls. The native checkbox keeps its browser rendering. Increased contrast adds the kit outline. The empty todo already has a higher ratio with today's text colour, so applying the kit border there lowers its contrast.

These resting ratios come from isolated Chromium probes on the default page and card surfaces with transitions disabled. The standard values also match the captured screens above.

| Mix edge | Standard light | Increased light | Standard dark | Increased dark |
| --- | ---: | ---: | ---: | ---: |
| Input on page | 1.331 | 8.684 | 1.602 | 7.872 |
| Editor number stepper on card | 1.246 | 8.684 | 1.241 | 7.112 |
| Empty todo on page | 12.907 | 8.684 | 10.545 | 7.872 |

Menu items and the palette search have no enclosing control strokes. Their nearest lines are structural hairlines against the inside surface. They stay below 3 in every version and must never be the only way to recognise a control. Today's default selected text and destructive action miss 4.5 in both schemes. Today's Violet checked fill misses 3 in dark. The full dark kit prompt has little margin. Mix keeps today’s dark prompt.

**Remaining interaction failures.** The new raw Able palette clears the upstream state checks below. OpenBook's [button](../../packages/ui/src/components/ui/button.tsx) still uses `hover:bg-primary/90`. Hover Connect in the light form and the label drops from 4.58 to 3.89 in Today, OpenBook and Mix. House drops to 4.35 in dark. Review an opaque, contrast-tested hover fill for the default accent before adopting controls. In dark Mix the trash action clears 4.5 even on hover, with little margin.

**Field checks.** In both schemes the Chromium spec compares computed border colours for 18 controls in Mix and Today at rest and on hover, including the editor search trigger. It also checks keyboard focus on an empty todo, a disabled todo at rest and on hover, and an editor select hovered while focused or marked invalid. In each preview it checks the plugin field’s focus, error and disabled states, then switches to increased contrast to verify the kit field borders, native checkbox outline and rendered contrast. The search trigger uses the panel border and is checked separately at standard contrast.

**Keyboard.** After each Settings and Teal capture, the spec tabs away and back onto the off switch. It checks visible keyboard focus, the Settings shadow ring and the editor’s 2px outline with 2px offset. The preview removes the thumb shadow and insets its ink by 1px with a transparent border. That leaves a 2px clear gap inside the resting track edge. The edge steps aside on keyboard focus.

## Running it

Use Node 24, with DESIGN pointing to the built `packages/design` directory or its `dist`. The [generator](../../scripts/generate-able-tokens.mjs) checks for an entry point and checks the approved revision and SHA-256 before importing any code. It hashes sorted relative JS paths with forward slashes, each followed by NUL and the binary SHA-256 of that file. The supplied archive has no git history. This identifies the approved build, without independently proving its source history.

```sh
node scripts/generate-able-tokens.mjs "$DESIGN" 219941af38554b7a36d8cf9d17d278a369fe528f
```

For the next reviewed build, verify its provenance, then replace the revision and digest together in `approved` in one edit. Pass that revision when regenerating. A digest mismatch reports the computed value. Review both generated files. The rejection tests run during `pnpm verify` through `check:gen` without needing Able. Run them separately with `node --test scripts/generate-able-tokens.test.mjs`.

The bridge is currently opt-in. Set `document.documentElement.dataset.ads = 'mix'` or use `'openbook'` for the full palette. Remove it with `delete document.documentElement.dataset.ads`. No preference or sync field is created. ThemeProvider follows the same resolved scheme that sets `.dark`, observes the attribute and listens for increased contrast. House is available as `'house'` only in a development UI build or a capture build. A dev shell consuming an ordinary prebuilt UI also needs the capture build to show House.

With Playwright Chromium installed, set ADS1_DIR to a writable directory outside git. Run the [capture command](../../scripts/capture-able-comparison.mjs) from the repo root.

```sh
node scripts/capture-able-comparison.mjs "$ADS1_DIR"
```

It builds the libraries with `VITE_ADS_CAPTURE=1`, renders the scenes and restores the production UI build on exit. It writes `{scene}-{light,dark}-{today,openbook,mix,house}.{png,json}`, the offline comparison, `kits.txt` and `contrast.md`. The judgements here refer to 219941a. Review them again on refresh.

For a diagnostic run against libraries already built with the capture flag, use

```sh
WATCHPACK_POLLING=true CI=1 SINGLE_PROCESS=1 OPENBOOK_WEB_PORT=3741 ADS1_DIR="$ADS1_DIR" \
  pnpm --filter @book.dev/web exec playwright test able-comparison.spec.ts \
  --grep 'Able comparison' --workers=1 --retries=0 --reporter=list
```

For the separate `before` series, build the unmodified UI from f20e828d and run this spec against it with `ADS1_BASELINE=1`. Match the browser, fonts and machine.

## Bridge contract

[The generator](../../scripts/generate-able-tokens.mjs) is the single kit definition. The generated [OpenBook](../../packages/ui/src/lib/ableTokens.gen.ts) and [House](../../packages/ui/src/lib/ableHouse.gen.ts) files record both inputs, the approved revision and the build digest. Both are friendly, product and explicitly flat. The house uses the remaining defaults. OpenBook sets #1c79c4, neutral hue 75, chroma 0.006, contrast 0.5, crisp web emphasis, no press scaling and a 2px focus ring. It specifies radii 4/6/8/12px, heights 28/36/44px and durations 80/160/240ms.

The generator uses `kitColors` for standard and increased contrast and `hslChannels` for bare HSL triplets. It flattens translucent fills once over the kit window so consumers can still write `hsl(var(--primary) / 0.1)`. Scrim alone carries alpha. On paper, tinted sheets and custom page colours the flattened fills approximate their appearance over the original window. The app imports HSL channels and rem radii only.

The table describes the full OpenBook and House previews. Mix keeps today's field edges in both schemes at standard contrast. It otherwise uses the OpenBook mapping in light. In dark it starts from today’s palette, including the sheet, page, muted text, placeholder, actions and scrim. The off track, menu dividers and separation of danger ink from fill apply to every preview.

| Able source, omitting `--able-color-` | OpenBook destination and policy |
| --- | --- |
| window-background, control-background | `--background` gets the window except OpenBook light uses the white control surface. `--card` gets control. Page background overrides still win. |
| sidebar-background | `--desk` and the lightness of tinted `--sheet-1`, preserving the second sheet’s lightness difference. OpenBook light keeps its original desk token and pale accent sheet. That sheet is the visible cool blue-grey surround at the default accent. |
| elevated-background, scrim | `--popover`, `--scrim`. OpenBook dialogs using background still use the page surface. Blur remains independent. |
| label | `--foreground` and the foregrounds for card, popover, secondary and accent |
| secondary-label, placeholder | `--muted-foreground`, `--muted-foreground-strong` and `--placeholder-foreground`. The two muted levels converge. |
| fill-hover, fill-pressed | `--muted` and `--secondary` use hover. `--accent` is the neutral pressed fill. Interactive hover still tints with primary. |
| accent, on-accent, focus-ring | `--primary` and `--brand`, their foregrounds and `--ring` on the default theme. Named accents retain all their pairs. |
| accent-subtle, on-accent-subtle | Default accent only. Map to `--brand-subtle`, selected wash and ink/rail. Strong wash adds 5% primary. In dark Mix, tint the existing sheet with selection ink at 15.5% (16% on hover). The kit wash is designed for a different sidebar lightness. Full-colour chrome remaps locally. |
| danger-text, danger, on-danger | `--destructive` uses the dedicated danger-text token. Solid destructive actions use `--danger-button` and `--destructive-foreground`, today’s pair in dark and the kit pair in light. Status, tag and chart palettes stay independent. |
| control-border, border | OpenBook and House use the kit control border for fields and empty boxes. Standard Mix keeps today's composed `--input` and `--border`. Panels and menu dividers use today's hairline for OpenBook and Mix. House and all increased-contrast previews use the kit panel border. |
| Local outline and switch | `--outline-border` uses the composed unbridged input line, including local grey family and intensity, on outline buttons and pickers. `--switch-off` is neutral at 55% lightness in light mode and 48% in dark, used for the hollow outline and thumb. Increased contrast takes kit border and control-border respectively. |
| Radius small, control, large, xl | Map directly to `--radius-sm`, `--radius-md`, `--radius-lg` and `--radius-xl` for all previews. The underlying 8px base stays in the app stylesheet. |

[The React-free policy](../../packages/ui/src/lib/ableBase.ts) resolves the preview into named options before [composition](../../packages/ui/src/lib/themes.ts). [The root adapter](../../packages/ui/src/lib/ableAppearance.ts) owns extra roles and restores the original inline values. [Shared controls](../../packages/ui/src/lib/ableControls.css) apply to every preview. [Standard Mix](../../packages/ui/src/lib/mixFields.css) leaves editor, form and plugin edges to the app stylesheet. It restores the original foreground for empty checkboxes and todos and the 20% foreground hover on editor selects, the editor search trigger and form fields. [Kit field rules](../../packages/ui/src/lib/ableFields.css) apply to the other previews and to all three with increased contrast. Focus, invalid and disabled retain their own treatments.

Grey themes still choose warm, cool or zero saturation. Other themes use kit hues, with secondary ink providing a tint for rounded-to-grey fills. Interface and control intensity retain their separate multipliers and floors. Full-accent sheets keep named lightness and ink exceptions, the dark blend, veil and local chrome remap. Swatches use the same base. Page overrides merge over global settings and rebind Tailwind colour aliases and hover on the page wrapper. This prevents inherited root aliases from masking a local primary. Portalled app chrome follows the root. The preview never becomes document data.

## Differences to carry through migration

The [design system manifest](./design-system-manifest-2026-10.md) and [spacing manifest](./spacing-manifest-2026-08.md) remain the app contract. Measurements below use the built 219941a tokens at a 16px root.

| Area | Difference and recommendation |
| --- | --- |
| Surface hierarchy | Able's grey window sits behind white controls. OpenBook puts white paper on a cool blue-grey surround by default and distinguishes pages, two sidebar sheets and portals. Keep the paper exception and local sheet composition. Ask for a content surface independent of control fill. |
| Semantic colour | Able separates accent ink, action fill, selection and hover pairs. OpenBook uses primary and destructive as both ink and fill, calls a neutral fill accent and uses translucent washes. Retain the default selection fix and the split between danger ink and fill. Introduce separate link and interactive surface roles before swapping every primary usage. Preserve the editor selection wash and explicit status glyphs. |
| Edges and focus | Keep panel hairlines independent from field identification. OpenBook clickable focus is a 2px ring with 2px offset, while fields keep a flush 3px glow and coloured border. The house ring is 3px with 2px offset. Apply focus colour only, including in house previews. Check native boxes in forced colours. |
| Shape | The explicit steps now match OpenBook at 4/6/8/12px. House displays 5/10/20/30px for comparison. Keep window corners and pills separate. |
| Density and targets | OpenBook emits 28/36/44px, House 29/36/43px. Height is unbridged. Leave 44px unused. OpenBook’s large control is 36px. Preserve the 28/36px ladder and 4px grid with dense 10 × 6, panel 12 × 8 and menu 8 × 6 recipes where used. Preserve legacy 24/32 aliases during migration, including the 32px icon picker. Check hit area overlap in narrow tree rows before adding hit slop. |
| Type and labels | Product body is 15px system sans. Keep app-only InterVariable, 16/24 reading text and 14/12 UI hierarchy. Friendly uses natural case but 0.0022em label tracking. Keep sentence case and normal tracking on eyebrow labels. Preserve shortcut glyph handling. Never ship the app face or a font reset into documents or the viewer. |
| Time and easing | Explicit steps now give 80/160/240ms. House yields 100/200/350ms with emphasis overshoot. Crisp removes that overshoot. Retain 80/160/240ms CSS, OpenBook curves and the separate interruptible chrome springs (seconds/bounce 0.08/0, 0.16/0, 0.24/0.12). Exits take the quicker tier, using the existing spring exit tweens 60/120/160ms and existing CSS fade rules. Keep reduced motion, including instant hover placement. |
| Press and depth | Both request flat, now the default. OpenBook sets `press: 'none'` (scale 1). House uses 0.985. Keep colour-only presses, existing hover and shadow recipes, and existing overlay entry scale. No dependencies on relief, corner, press tokens or Able component selectors. |
| Stacking and state | Able uses sticky/header/progress 10/20/30, overlays 1000 in DOM order and toast 1100. OpenBook needs overlay/drawer/menu/submenu/lightbox/toast 40/45/50/55/60/100 plus local layers. Keep the app stack. Able now supports individual layer overrides and respects the overlay level for popovers. Map React Aria state attributes to existing focused, disabled, selected and invalid behaviours in adapters. Portals need explicit theme scope. |
| Styles and distribution | Only colour and radius are needed here. Space, text, duration, ease and layer are stable candidates with the exceptions above. If any future page loads Able styles, import `@able.online/design/layers.css` **before Tailwind or any other stylesheet**. It declares Tailwind’s properties, theme and base layers, the Able sublayers, then components and utilities. This replaces the hand-written layer declaration. Keep core block utilities within the export mirror. Camel-case generated keys avoid Tailwind discovering unintended utilities in data. |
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
| switch | Switch and SettingList integrate label and description | Translate checked events, Radix state and form hooks. Preserve 36 × 20 track, 16px thumb box and separate off ink. |
| select | Select, ListBox and optional ComboBox add collection semantics and search | Adapt option/optgroup, type-ahead, synthetic target/currentTarget, unstyled triggers, refs and matched width. This is an overlay too. |
| empty-state | EmptyState adds a heading and action slot | Restore role=status, hint and the compact overlay versus centred panel layouts. |
| skeleton | Skeleton adds hidden decorative text, avatar and block shapes, and animation choices | Span replaces the div. Retain exact reserved space, shimmer and reduced motion. |
| tooltip | Tooltip and TooltipTrigger provide trigger association and placement | Check delay provider, disabled targets, focus, touch, Radix Slot and portal scope. |
| info-tip | Tooltip plus icon-only Button can share semantics | Keep translated accessible name, pre-line text, width cap and small focusable trigger. |
| popover | Popover provides placement and kit scope | Replace custom anchor, collision variables, autofocus hooks, outside interaction and nested dismissal together. |
| dropdown-menu | MenuTrigger, Popover, Menu, MenuItem and SubmenuTrigger add typed collections, description and danger tone | Translate checked/radio selection keys, keep-open actions, shortcuts, trigger refs, hover and nested motion. |
| context-menu | Menu can share action rows | No equivalent context trigger here. Preserve pointer anchoring, keyboard invocation, long press and return focus. |
| menu-components | MenuItem and MenuSeparator can share a typed action model | Keep one item list for context and dropdown, width constants and destructive treatment. Adapt onSelect and checked props. |
| menu-density | Space and row tokens offer common insets | Removed 2026-12-22 by owner ruling: every menu row is 28px with one text size, and there is no density setting. |
| dialog | Dialog, AlertDialog and Sheet offer safe initial cancel focus and action roles | Actions stay open on false or rejected promises. Check first-field and Cancel focus, validation and async errors. Preserve controlled state, sizing, blur and return focus. |
| command | CommandPalette adds cancellable async search and recents | Shortcut listening is now opt-in. Leave it off. Keep one shortcut owner, cmdk ranking, rich results, current marker and groups until parity. |
| overlay-motion | Duration and ease can express basic transitions | No matching lifecycle helper. Keep anchor-relative entry, bounded properties, quicker exits and select dismissal exceptions. |
| fluid-hover | Per-item hover provides state on each row | No persistent moving object. Retain spring, geometry tracking, focus and reduced-motion jumps. |
| kbd | MenuItem.shortcut adds a display slot | Retain platform formatting, hydration safety, held-modifier reveal, reserved width and tooltip. |
| navigation-menu | Link or Tabs can cover simple destinations or switching panels | Neither provides Radix's linked trigger, shared viewport and indicator. Retain the composite. |
| scroll-area | No direct counterpart | Keep the viewport layout fix, thumb, corner, orientation and forwarded refs. |
| markdown | Text, Heading and Link could style individual nodes | Keep streaming partial Markdown parsing, code and literal fallback. Typography primitives supply no parser. |
| toast | Toast and ToastQueue offer focus navigation, status and announcements | React Aria APIs here are unstable. Actions persist indefinitely. Preserve singleton calls, permanent region, pause on hover/focus and seven-second Undo policy pending a decision. |
| tree | Tree adds lazy children and keyboard reorder | Only before/after drops. Preserve nesting, expanded ancestors, page icons, badges, context actions and trailing controls. |

Checkbox lives outside this primitive directory. Able Checkbox and CheckboxGroup would add group validation. Editor todos still need native check state, undo and the export mirror. Keep that boundary. Settings and the export dialog now use Able's Checkbox: see [First Able controls](#first-able-controls).

## First Able controls

Able 0.4.0 draws three controls, behind [ui/choice-controls.tsx](../../packages/ui/src/components/ui/choice-controls.tsx): `Segmented` (Settings › Appearance), `RadioCards` (Settings › AI, default engine) and `Checkbox` (the restore dialog in Settings › Backup, and Export books). Database rows, forms and editor to-dos keep native boxes.

- **They load on demand.** The three controls and their CSS are about 60 KB gzip, over the 45 KB budget, so the first screen that needs one fetches them. They are the one dependency `@book.dev/ui` bundles: left external, Next keeps React Aria parts these controls never use, and web fetches 159 KB. The licences ship in `dist/THIRD-PARTY-LICENSES.txt`. First load grows by about 2.5 KB on both. Until they arrive, or if they can't be fetched, a native control with the same size and colours does the job. Settings starts the fetch as it opens, and an export with books does while it checks access. If a swap still happens on screen, focus moves across and a press in progress finishes first. The page's Customise panel keeps native segments: a command can open it at once, before anything could load.
- **The colours are OpenBook's, for every accent.** `ui/able/controls.css` maps every colour the three controls read to the variables the app composes for the accent, scheme and Mix. A kit generated per accent would darken 10 of the 17 light accents (Amber `#eb980a` becomes `#a56700`), against the ruling on named accents, and a checkbox would stop matching the switch beside it. A test fails if Able starts reading a colour that isn't mapped.
- **The kit carries shape, type and motion:** 14px InterVariable, 28px with a mouse and 36px with a finger, 160ms for the sliding segment, none with Reduce Motion.
- **Able's `core.css` is left out.** Its rules for textured pages use a bare `:has()`, which makes the browser restyle the whole page after any change, and the stylesheet stays once loaded. In a page of 3,900 elements, one choice restyled 11,970 elements with it and 4,032 without (native: 3,814), and ten small edits elsewhere restyled 39,775 against 20. `controls.css` carries the few rules the controls need. The app build fails if a bare `:has()` returns, or if the compiled colours lose their light or dark scheme. A test pins `core.css` by hash to the Able version, so an update that changes it has to be read before it lands.
- **They stay out of documents.** `scripts/ableBoundary.mjs` runs in the app and viewer builds. It fails if Able or React Aria reaches the viewer, the export code or the stylesheet exports share, or if anything outside `ui/able/` imports Able.
- **In tests, load them first:** `beforeAll(loadChoiceControls)`. Otherwise a query can meet the native control or the Able one, depending on timing.

## Migration order

1. **Regenerate after Able’s contrast fix.** Completed at 219941a, with all eight scenes in both schemes and new interaction probes.
2. **Separate the shared roles.** Keep field and outline borders, off track, menu divider, danger ink and fill, and selected-page ink and wash independent. This trial exercises those roles behind the flag.
3. **Ship approved colours through existing OpenBook controls for every accent.** Preserve each named accent and its button text colour, even when contrast is weak. Cover reset, sync, system mode, both sidebars, page overrides and data colours. Recheck focus, disabled, invalid, pressed and pending states, zoom, forced colours, screen readers, narrow windows, RTL and dense code, tables and callouts.
4. **Map OpenBook into Able.** Component work from this step onward waits for the npm release of `@able.online/design`. The current bridge only carries Able values into OpenBook. Prove the reverse mapping on one Able button with the preview off, all accents, both modes, page overrides and portals.
5. **Move simple controls.** Start with badge and skeleton, then button, icon button, label and text field behind existing signatures. Verify refs, names, keyboard submission and validation. Retain the hollow off track when moving Switch.
6. **Move complete overlay flows.** Start with a standalone tooltip or popover, then a whole menu family, then a dialog with its internal selects and menus. Keep each flow on one overlay library. React Aria and Radix nesting is unproven in both directions. Test Escape one level at a time, outside press, focus return, inert siblings, scroll lock, portal colour, stacking and rapid reopen. Treat the palette and toast region separately.
7. **Retire aliases and the preview flag.** Require parity across saved preferences, old documents, app and presentation, and exported HTML and the standalone viewer. Keep page tree navigation and document rendering as separate projects.

## Able changes and remaining requests

**Met in 219941a.** The kit can specify every requested radius, height and duration step, disable press travel, and stay flat. The generator consumes resolved web palettes including increased contrast and the derived field edge. Able’s new layer order is in `@able.online/design/layers.css`. Able also ships a shared CSS layer order, class-based dark mode, inherited scheme, token-only provider scope and individual stacking levels. The upstream state contrast and high-contrast solid label requests are met for the tested colours. The measurement below covers 108 text and surface combinations per kit, scheme and contrast setting.

| Raw web palette | Standard light / dark minima | Increased light / dark minima | Increased solid accent label, light / dark |
| --- | --- | --- | --- |
| OpenBook | 4.60 / 4.64 | 7.12 / 7.10 | 7.17 / 7.15 |
| House | 4.60 / 4.63 | 7.11 / 7.14 | 7.12 / 7.14 |

In the OpenBook kit, the two lowest standard pairs are danger text on the pressed sidebar and accent text on a pressed elevated surface. The states use each surface at rest, with hover or pressed wash, or with the selected tint. Selected rows use their own text set. Able excludes tertiary ink and status text on selected tints from this guarantee. OpenBook composites its own hovers and keeps named accent colours. Use the rendered table above to judge the actual app.

**Still open**

- **Paper.** Compare light window and control in the first kit below. Only control is white. A separate paper role would keep the page independent from controls.
- **Label tracking.** The friendly label still emits 0.0022em. Allow normal tracking for OpenBook's small labels.
- **Overlay interoperability.** Open a React Aria Select in a Radix dialog, choose with the keyboard, reopen and press Escape twice. Repeat with the libraries reversed and test outside press. Check one dismissal per step, scroll unlock, visible focus return and usable portal content. Keep whole flows together until tested.

**Breaking changes relevant to future migration.** The changelog moves the default relief to flat, changes the default friendly press, updates web colours independently of native output and changes kit IDs. Resolve IDs from the kit. Handle the new inherited scheme. Use `scope="tokens"` for host integration and `scheme="inherit"` where the app supplies the CSS colour scheme. The new Form can focus an error summary. Date pickers now use header buttons and six calendar rows. Breadcrumbs use explicit children. Check these contracts when moving a flow. CommandPalette shortcut and Dialog action changes appear in the inventory above.

To reproduce the token measurements, point DESIGN at the package root.

```sh
node --input-type=module - "$DESIGN/dist/index.js" <<'NODE'
import {readFileSync} from 'node:fs'
const {createKit, buildTokens, kitColors, engine} = await import(process.argv[2])
const header = readFileSync('packages/ui/src/lib/ableTokens.gen.ts', 'utf8').split('\n')
for (const line of header.slice(1, 3)) {
  const kit = createKit(JSON.parse(line.slice(line.indexOf('{'))))
  const {vars} = buildTokens(kit)
  for (const [name, value] of Object.entries(vars)) {
    if (/radius-|duration-|control-height-|label-tracking|window-background|control-background|press-scale/.test(name))
      console.log(name, value)
  }
  for (const contrast of ['standard','more']) {
    const colors = kitColors(kit, {contrast})
    for (const scheme of ['light','dark']) {
      const c = key => engine.parseHex(colors[key][scheme].hex)
      const pairs = []
      for (const surface of ['window','elevated','control','sidebar']) {
        const base = engine.composite(c(surface + '-background'), c('window-background'))
        for (const wash of [null,'fill-hover','fill-pressed','accent-subtle']) {
          const bg = wash ? engine.composite(c(wash), base) : base
          const inks = wash === 'accent-subtle' ? ['label','secondary-label','on-accent-subtle']
            : ['label','secondary-label','accent-text','link','danger-text','warning-text','success-text','info-text']
          for (const ink of inks) pairs.push([engine.contrastRatio(engine.composite(c(ink), bg), bg), surface, wash, ink])
        }
      }
      console.log(contrast, scheme, pairs.sort((a,b) => a[0] - b[0])[0],
        'solid accent', engine.contrastRatio(c('on-accent'), c('accent')))
    }
  }
}
NODE
```

## Evidence with the bridge off

**App.** Compared with main at f20e828d, `composeAppearance` and `appearanceStyle` returned identical results across 9,792 combinations of theme, intensity pair, scheme, sidebar and page background. The [theme tests](../../packages/ui/src/lib/__tests__/ableAppearance.test.tsx) also check full root inline style restoration after switching live.

All 16 reference frames match Today in every measured root value, colour pair and ratio. Eight frames were pixel-identical. Across 17,612,800 pixels, 57 differed by at most 2 out of 255 in any channel. See `parity/off-comparison.txt` for the counts and bounds. Repeating the appearance and file checks with the 4.0.0 release manifests from 467346fd also gave identical results.

**Export and viewer.** We rebuilt the standalone viewer and UI stylesheet on both revisions. The HTML fixture creates fresh document IDs, so both runs used the same saved page and site inputs and identical metadata. All four pairs passed `cmp`. The hashes below identify this run's files. Use `shasum -a 256 -c files.sha256` in the captures' `parity` directory to check them.

| Artefact | Shared SHA-256 |
| --- | --- |
| Standalone viewer JS | `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4` |
| UI dist/style.css | `21e966f7663412c7294bfb94610e63285770c47a019137e2d3df2e679eb4c6ef` |
| Exported page | `90ba18a88763d5a303a7d304bd12815fbae7870617038aee1eb7d5035a787b7c` |
| Exported site | `10b402288fef702dd776b9634b857304b6d09f0042c281ead1ad92f5d1946f09` |

## Production size and House exclusion

Node 24 production builds compared with e95c727e on the same machine. Totals sum every JS file and gzip each file separately with Node defaults. The UI and Next outputs overlap.

| Output | Raw bytes before → after | Gzip bytes before → after |
| --- | --- | --- |
| UI dist · 23 files | 6,515,096 → 6,515,098 (+2) | 1,934,143 → 1,934,197 (+54) |
| Next static · 59 files | 14,211,579 → 14,211,529 (−50) | 4,177,866 → 4,177,966 (+100) |

None of the four House accents occurs in the UI or the Next client or server JS. The UI also has no quoted house selector. The light OpenBook accent remains in one UI and two Next client files. Reproduce on this revision with the following commands. The final search should return no matches.

```sh
pnpm build:libs
pnpm --filter @book.dev/web run build
rg -l -F -g '*.js' -e '223.04 100% 63.92%' -e '224.54 79.51% 52.16%' \
  -e '225.16 79.17% 47.06%' -e '221.51 100% 71.37%' \
  packages/ui/dist packages/web/.next/static packages/web/.next/server
```
