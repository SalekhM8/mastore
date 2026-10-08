# Design research: Liquid Glass, glassmorphism, Apple and Sony

Gathered 8 Oct 2026 for the Mastore HQ redesign. Each point is marked **[measured]** (read from the company's
own production CSS), **[Apple]** (Apple's WWDC25 guidance), or **[secondary]** (third-party write-up).

## 1. Apple Liquid Glass: the principles

- **Glass is the control layer, never the content.** "Liquid Glass defines a new functional layer in the UI,
  floating above your content to bring structure and clarity, without ever stealing focus." [Apple, WWDC25 356]
  For us: glass on the sidebar, top bar, floating action bars, popovers and the publish dock. Not on tables,
  cards of data, or forms.
- **No glass on glass.** One glass layer per area. Content flows *behind* glass (the sidebar is inset and content
  scrolls under it). [Apple]
- **Hierarchy from layout and grouping, not decoration.** Apple tells developers to remove extra borders and
  backgrounds added for emphasis. The primary action is the one tinted control. [Apple]
- **Three shape types.** Fixed radius; capsule (radius = half height); concentric (inner radius = outer radius
  minus padding). Large controls are capsules. [Apple]
- **Typography got bolder and left-aligned** in alerts and onboarding for legibility. [Apple]
- **Scroll edge effects** clarify where floating UI meets content; one per view; not decorative. [Apple]
- **The lesson from iOS 26:** some screens fell to 1.5:1 contrast; Apple added Reduce Transparency and a "Tinted"
  mode, and refined it again in iOS 27. Legibility beats effect. [secondary: Infinum, BGR, andrew.ooo]

## 2. Apple's web system, measured from apple.com (UK)

| Token | Value |
|---|---|
| Text primary | `rgb(29,29,31)` (#1d1d1f) |
| Text secondary | `rgb(110,110,115)` / `rgb(134,134,139)` |
| Page alt background | `rgb(245,245,247)` (#f5f5f7) |
| Hairline | `rgb(210,210,215)`, `rgb(232,232,237)` |
| Action blue | `#0071e3`, hover `#0076df`, active `#006edb`; links `rgb(0,102,204)` |
| Button radius | `980px` (capsule); block buttons `8px` |
| Button padding | `12px 22px` (large), `9px 16px` (small); min width 60 to 70px |
| Focus ring | `2px solid #0071e3`, offset `1px` (3px on containers) |
| Nav glass | `backdrop-filter: saturate(180%) blur(20px)` over `rgba(250,250,252,.8)` light / `rgba(22,22,23,.8)` dark |
| Easing | `cubic-bezier(.4,0,.6,1)` (most common), `cubic-bezier(.25,.1,.3,1)` for movement |
| Durations | colour `.32s`, transform/padding `.3s` |
| Type | 17px body, `letter-spacing -0.022em`; 24/28/32px headings weight 600; 48px display `-0.002em` |

Takeaways: tight negative tracking at body sizes, generous line-height, near-black not pure black, one blue,
capsule buttons, a single real blur (the nav) with an 80% opaque fallback colour so text never depends on the blur.

## 3. Sony / PlayStation, measured from playstation.com design kit

| Token | Value |
|---|---|
| Ink | `#1f1f1f` (most used), `#363636` |
| Primary blue | `#0072ce`, deep `#00439c`, bright `#00a2ff` |
| Neutrals | `#f5f5f5`, `#f5f7fa`, `#dedede`, `#a8a8a8`, `#707070` |
| Accents | gold `#e7cd78`, red `#e32649` |
| Spacing | 2px base scale (`--space-1: 2px`, `--space-2: 4px` ...) |
| Corners | small token scale (`--corner-size-0: 2px` upward), plus 50% circles |
| Shadows | `0 var(--space-2) var(--space-3) 0 var(--shadow-color)` with separate base / hover / active shadow colours |
| Motion | `all .2s ease-in-out` on controls; `box-shadow .2s ease-in-out`; `.25s` for larger moves |
| Hover | `transform: scale(1.05)` most common, `1.025` subtle, `1.1` emphasis |
| Type | SST (weights 300 to 700); SST Condensed and Bebas Neue for display |

Takeaways: the "power-on" feel comes from **scale + shadow deepening together on hover** and a separate darker
pressed state, all in about 200ms. Light weight (300) display type at large sizes reads premium. [measured]
A third-party summary also reports 300 to 500ms cinematic transitions and 44px minimum targets. [secondary]

## 4. Building glass that looks real in a browser

Layers, top to bottom [secondary: webtricks.dev, LogRocket]:

1. **Frost:** `backdrop-filter: blur(10 to 20px) saturate(160 to 180%)` (+ `-webkit-` prefix). Below 8px looks out
   of focus, above 30px looks like fog.
2. **Tint:** a translucent fill, roughly `rgba(255,255,255,.10 to .80)`. It must carry legibility on its own.
3. **Rim:** `1px` border at `rgba(255,255,255,.18 to .5)`.
4. **Specular:** inset highlights, e.g. `inset 0 1px 1px rgba(255,255,255,.55)` top,
   `inset 0 -1px 1px rgba(255,255,255,.3)` bottom.
5. **Sheen:** a pseudo-element with `linear-gradient(135deg, rgba(255,255,255,.45), rgba(255,255,255,.08) 28%,
   transparent 58%)`, `mix-blend-mode: screen`.
6. **Depth:** outer shadow like `0 8px 32px rgba(0,0,0,.25)`.
7. **Refraction (optional):** SVG `feTurbulence` + `feDisplacementMap` via `backdrop-filter: url(#...)`.
   **Chromium only**; Safari and Firefox ignore it and fall back to plain blur. Gate with `@supports`.

## 5. Rules for Mastore (what we will and will not do)

1. **Glass only on the floating layer:** sidebar, top bar, popovers, toasts, the publish dock, modals. Data
   surfaces (tables, product cards, forms) are solid. Apple's own rule, and the reason ours stayed fast.
2. **At most 2 to 3 blurred elements on screen.** Each `backdrop-filter` composites a layer; on 6 Oct, blur on
   every card made Safari sluggish and we removed it. [measured on our app]
3. **Text never depends on the blur.** Tint opaque enough for WCAG AA 4.5:1 on its own; honour
   `prefers-reduced-transparency` (and `prefers-contrast: more`) by making glass solid.
4. **Capsule primary buttons**, Apple padding scale, one tinted primary action per view.
5. **Sony-style press feel:** hover lifts (scale 1.02 to 1.03, shadow deepens), press settles (scale .98, darker
   fill), 200ms, Apple's `cubic-bezier(.4,0,.6,1)`. Honour `prefers-reduced-motion`.
6. **Concentric radii:** inner radius = outer radius minus padding, everywhere.
7. **Refraction is a garnish:** Chromium-only, gated, never on text.
8. **Brand colours and type come from the Mastore style guide;** this document supplies the material, shape and
   motion rules.

## Sources

- Apple, *Get to know the new design system*, WWDC25 session 356: https://developer.apple.com/videos/play/wwdc2025/356/
- Liquid Glass overview: https://en.wikipedia.org/wiki/Liquid_Glass
- apple.com/uk production stylesheets (main.built.css, globalheader.css), read 8 Oct 2026
- playstation.com psw-styles.css and pdc.designkit CSS, read 8 Oct 2026
- Infinum, *iOS 26 Liquid Glass: sleek, shiny, and questionably accessible*: https://infinum.com/blog/apples-ios-26-liquid-glass-sleek-shiny-and-questionably-accessible/
- WebTricks, *Liquid glass in CSS*: https://webtricks.dev/blog/liquid-glass-css
- LogRocket, *How to create Liquid Glass effects with CSS and SVG*: https://blog.logrocket.com/how-create-liquid-glass-effects-css-and-svg/
- PlayStation DESIGN.md (third-party): https://github.com/Khalidabdi1/design-ai/blob/main/design-md/playstation/DESIGN.md
- ToolboxHubs, *CSS glassmorphism in 2026*: https://toolboxhubs.com/en/blog/css-glassmorphism-guide
