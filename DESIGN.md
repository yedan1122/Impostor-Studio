# DESIGN.md — Impostor Studio

Mode: Operate. Visual world: instrument bench. Graphite surfaces, hairline rules, one amber accent reserved for measurement and the wire overlay.

## Palette — PAPER TTY

Two zones, and they never share a text colour.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#E7E4D9` | page, top bar, rails, status line (paper) |
| `--panel` | `#ECE9DE` | panel shell |
| `--panel-2` | `#F0EDE2` | control surface |
| `--line` | `#777B6E` | control boundary |
| `--line-soft` | `#C3C0B4` | decorative rules |
| `--ink` | `#242720` | primary text |
| `--ink-2` | `#616558` | secondary text |
| `--accent` | `#596449` | primary action, focus, processing |
| `--accent-ink` | `#F0EDE2` | text on the olive button |
| `--ok` / `--bad` | `#3F5A35` / `#8A2F24` | semantic states on paper |
| `--view-bg-1` / `--view-bg-2` | `#11161C` → `#1F2930` | 3D viewport gradient |
| `--view-panel` | `#171D23` | floating HUD, task panel, frame navigator |
| `--view-ink` / `--view-ink-2` | `#DCE1DB` / `#9AA3A0` | text inside the dark zone |
| `--view-line` | `#333F48` | borders inside the dark zone |
| `--checker-a` / `--checker-b` | `#1D2328` / `#252C31` | transparency checker |

Calculated ratios on paper: ink 11.9:1, secondary 4.7:1, control boundary 3.4:1, olive button label 5.4:1. Opacity, hover, disabled and composited overlays still need a browser check.

## Type

- UI: `system-ui, "Segoe UI", "Noto Sans SC", "Microsoft YaHei", sans-serif`
- Numbers: `ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "Courier New", monospace`, `font-variant-numeric: tabular-nums`
- Scale: 11 helper / 12 title / 12 label / 12 numeric / 13 body. Nothing below 11px.
- Weights: brand and module titles 600, body and labels 400, primary button 600.
- Never write `font: <size>/<line> inherit`. `inherit` is not part of the `font` shorthand, the declaration is dropped and the control falls back to the UA font. Use explicit `font-family` / `font-size` / `line-height`.
- The wordmark is a 5×7 pixel grid rendered as an SVG of 1-unit rects, 89×7 units at 2px per unit, with the readable name in a visually hidden span.
- Module heads draw their dot leader with a pseudo-element, so it never enters a label or an accessible name.

## Space and shape

4px base. Panels pad 16, groups separate 20, sections 28. Radius 4 panels, 3 buttons, 2 canvases, 999 only for status dots. No pills as controls. Hairline 1px `--line`.

## Depth

One shadow: `0 18px 40px rgba(0,0,0,.45)`, only on the stage. Focus ring: 2px `--accent` at 40% offset 2.

## Motion

One authored moment: the stage border and shadow settle in 260ms `cubic-bezier(.16,1,.3,1)` when a bake finishes. Progress bar width transitions 120ms linear. Nothing else animates.

Segmented controls are underline tabs (2px accent bottom border), never filled pills.

Language: paper print terminal. Character tokens (`[READY]`, `[RUN]`, `[DONE]`, `[FAIL]`) as the interaction voice, pixel marks as the identity, dot leaders only as decoration (never in a label or the accessibility name). Status reads `[READY]` `[RUN]` `[DONE]` `[FAIL]` followed by Chinese, so scanning uses the bracket token and comprehension uses the Chinese. Panel titles carry two-digit numbers (01 输入 … 06 视角图集). The wordmark is a 12×12 pixel octahedron drawn as crisp rectangles, not a font glyph or emoji. The octahedral frame navigator is the one signature graphic: 64 cells laid out as a diamond by (i−j, i+j−7), active cells outlined by blend weight.

## Browser surfaces

Selection `--accent` at 30%. Scrollbar thumbs `--line`, track transparent. Focus-visible ring everywhere. Caret `--accent`.

## States

Empty (drop target), loading (bar + percentage), done (stat row + stage glow), error (inline strip with recovery). Disabled controls at 40% opacity, no pointer events.
