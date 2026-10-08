# Mastore design system

Built 8 Oct 2026 from two sources and nothing else:

- **The style guide** `docs/design/source/style-guide.png` (colours, type, every component). Colours were read
  pixel by pixel with sharp (median of a 3×3 or 5×5 patch). Labelled hex values on the board win over sampled ones.
- **The material research** `docs/design/research-glass-apple-sony.md` (glass, shape, motion, accessibility).

Each token below says where it came from: **[label]** printed on the board, **[sampled]** read from the board's
pixels, **[Apple]** / **[Sony]** measured from their production CSS, **[derived]** computed from the others.

## Colour

| Token | Value | Source | Used for |
|---|---|---|---|
| `orange-600` | `#FF5B32` | [label] Vivid Orange Red | primary fills, active nav, icons, headings, focus |
| `orange-500` | `#FE734E` | [sampled] ramp 500 | top of the primary button's gloss |
| `orange-400` | `#FD9A79` | [sampled] ramp 400 | hover borders |
| `orange-300` | `#FDB69A` | [sampled] ramp 300 | secondary button border |
| `orange-200` | `#FDD1BB` | [sampled] ramp 200 | focus halo |
| `orange-100` | `#FEE3D0` | [sampled] ramp 100 | active sidebar item, selected rows |
| `cream` | `#FFF2CF` | [label] Light Cream | wordmark and button on orange |
| `page` | `#FCF1DE` | [sampled] board background | `<body>` |
| `surface` | `#FEF6E9` | [sampled] panels, cards, inputs | cards, tables, inputs |
| `sunk` | `#FAF3E7` | [sampled] table header, search field | table header, wells |
| `line` | `#E8E1D3` | [label] Soft Grey | every hairline and outline |
| `line-strong` | `#D9D1C4` | [sampled] disabled button fill | disabled fills, stronger rules |
| `ink` | `#1A1A1A` | [label] Charcoal | text |
| `ink-2` | `#4B4642` | [sampled] body copy | secondary text |
| `ink-3` | `#88847A` | [sampled] empty-state help text | hints, placeholders |
| `ink-4` | `#BAB3A4` | [sampled] disabled text | disabled |
| `ok` / `ok-ink` / `ok-tint` | `#0A802C` / `#0F5128` / `#EDF3E0` | [sampled] In Stock, Active | |
| `warn` / `warn-ink` / `warn-tint` | `#F05C10` / `#FC360C` / `#FAEBD5` | [sampled] Low Stock | |
| `bad` / `bad-ink` / `bad-tint` | `#FD0E0B` / `#F50A07` / `#FEE1D4` | [sampled] Out of Stock, Error | |
| `muted-dot` | `#9E958D` | [sampled] Draft dot | |

No other colours are used anywhere. Marketplace logos keep their own colours inside their chips.

### Contrast (WCAG 2.2, computed)

| Pair | Ratio | AA |
|---|---|---|
| `ink` on `page` | 15.6 | pass |
| `ink-2` on `page` | 8.3 | pass |
| `ok-ink` on `ok-tint` | 8.3 | pass |
| white on `orange-600` | 3.1 | large text only (≥ 24px, or ≥ 18.7px bold) |
| `orange-600` on `page` | 2.8 | fails for body text |
| `warn-ink` on `warn-tint` | 3.2 | large text only |
| `bad-ink` on `bad-tint` | 3.4 | large text only |
| `ink-3` on `surface` | 3.5 | large text only |

The board's orange cannot carry small text at AA. So small orange text is always semibold and paired with
something else (an icon, an underline, a position). Body copy is never orange. To reach AA everywhere, the only
change needed is a darker orange text token. That is a brand decision for the founder.

## Type

Typeface: **Plus Jakarta Sans** (Google Fonts, OFL). The board does not name its face. Twelve geometric sans
faces were rendered beside the board, and this one matched best: wide letters, a two-storey `a`, a single-storey
`g`, and a geometric bold italic for the emphasis words ("*everything*", "*store*"). [derived, compared visually]

| Style | Size / line | Weight | Tracking | Source |
|---|---|---|---|---|
| H1 | 64 / 72 | 500 | −0.025em | [label] + [Apple] negative tracking at display sizes |
| H2 | 48 / 56 | 500 | −0.022em | [label] |
| H3 | 32 / 40 | 500 | −0.02em | [label] |
| H4 | 24 / 32 | 500 | −0.015em | [label] |
| Body | 16 / 24 | 400 | −0.011em | [label] |
| Small | 14 / 20 | 400 | −0.006em | [label] |

Emphasis inside a heading is bold italic orange, as on the board. Headings in the app are `ink`. Marketing
display headings are `orange-600`, as on the board.

## Shape

| Element | Height | Radius | Source |
|---|---|---|---|
| Button md | 44px | 14px | [sampled] about 0.3 × height; [Sony] 44px touch target |
| Button sm | 36px | 12px | [sampled]; [Apple] 9×16 padding |
| Input | 44px | 12px | [sampled] |
| Tag / pill | 28px | 10px | [sampled] |
| Icon chip | 32px | 9px | [sampled] marketplace chips in the table |
| Card | — | 20px | [sampled] |
| Table frame | — | 16px | [sampled] |

Concentric rule [Apple]: a control placed `p` pixels inside a container of radius `R` gets radius `R − p`
(minimum 8px).

## Material

- **Solid surfaces** for data: cards, tables, forms. `surface` fill, 1px `line` border, and a soft shadow
  `0 1px 2px rgba(26,26,26,.04), 0 8px 24px -12px rgba(26,26,26,.10)`.
- **Glass** only on the floating layer [Apple]: the sticky top bars, sticky action docks and the mobile drawer.
  The recipe:
  - `background: rgba(254,246,233,.78)` (the `surface` colour at 78%)
  - `backdrop-filter: saturate(180%) blur(20px)` [Apple nav]
  - a 1px rim at `rgba(255,255,255,.6)`
  - a top highlight `inset 0 1px 0 rgba(255,255,255,.7)`
  - depth `0 8px 32px -12px rgba(26,26,26,.18)`

  At most two blurred layers are on screen at once. If `prefers-reduced-transparency` or
  `prefers-contrast: more` is set, the glass becomes solid `surface`.
- **Tinted glass control**: the primary button. Like the logo's glossy ribbon, it is a gradient from
  `orange-500` to `orange-600`, with a specular top edge `inset 0 1px 0 rgba(255,255,255,.35)` and an orange
  glow shadow. [Apple Liquid Glass tinted control + logo]

## Motion

- Duration 200ms and easing `cubic-bezier(.4,0,.6,1)`. [Sony 0.2s] + [Apple curve]
- Hover: scale 1.02 and a deeper shadow. Press: scale 0.98 and a flatter shadow. [Sony power-on feel]
- Focus: a 2px `orange-600` outline at a 2px offset. [Apple focus ring, brand colour]
- With `prefers-reduced-motion`, there are no transforms and colour changes are instant.

## Components (board → code)

| Board | Code |
|---|---|
| Primary / Secondary / Tertiary / Disabled buttons | `Button` / `ButtonLink` with tone `primary`, `secondary`, `tertiary`, `danger` |
| Input states | `inputClass` (label, focus, error via `aria-invalid`, disabled) |
| Tags / Status | `Badge` tones `ok`, `warn`, `bad`, `neutral`, `muted`, `orange` with a dot |
| Marketplace chips | `ChannelChip` |
| Sidebar (left) | `Sidebar` |
| Navigation bar (top) | `SiteHeader` (marketing) and the app's mobile bar |
| Stat cards | `Stat` |
| Product table | `Table`, `Th`, `Td` |
| Upload / drag & drop | `PhotoPicker` drop zone |
| Empty state | `Empty` |
| CTA banner | `CtaBanner` |
| Logo tile and wordmark | `Logo`, `Wordmark`, `Mark` |
