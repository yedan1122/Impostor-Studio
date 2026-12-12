# DESIGN.md — Impostor Studio

Mode: Operate. Visual world: instrument bench. Graphite surfaces, hairline rules, one amber accent reserved for measurement and the wire overlay.

## Palette

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0b1012` | page |
| `--panel` | `#111a1d` | panels, rails |
| `--panel-2` | `#162125` | inputs, inset wells |
| `--line` | `#2b3a3e` | hairline borders |
| `--line-soft` | `#1a212b` | internal dividers |
| `--ink` | `#d8e6e7` | primary text |
| `--ink-2` | `#9db2b5` | secondary text |
| `--ink-3` | `#6f858a` | labels, disabled |
| `--accent` | `#80e6ae` | phosphor accent: measurement, active control, state markers |
| `--accent-ink` | `#04120b` | text on accent |
| `--ok` | `#80e6ae` | success |
| `--warn` | `#ffb454` | warnings |
| `--bad` | `#ff8f80` | errors |

Contrast: body `--ink` on `--bg` is 15.6:1; `--ink-2` is 8.4:1; `--ink-3` on `--panel` is 4.6:1 (labels only, never body).

## Type

- UI: `system-ui, "Segoe UI", "Noto Sans SC", sans-serif`
- Numbers: `ui-monospace, "SF Mono", "Cascadia Mono", Consolas, monospace`, `font-variant-numeric: tabular-nums`
- Scale: 11 label / 12 meta / 13 body / 15 control / 20 section / 26 wordmark
- Tracking: wordmark `0.14em` upper, headings `-0.01em`. No text below 11px.

## Space and shape

4px base. Panels pad 16, groups separate 20, sections 28. Radius 4 panels, 3 buttons, 2 canvases, 999 only for status dots. No pills as controls. Hairline 1px `--line`.

## Depth

One shadow: `0 18px 40px rgba(0,0,0,.45)`, only on the stage. Focus ring: 2px `--accent` at 40% offset 2.

## Motion

One authored moment: the stage border and shadow settle in 260ms `cubic-bezier(.16,1,.3,1)` when a bake finishes. Progress bar width transitions 120ms linear. Nothing else animates.

Segmented controls are underline tabs (2px accent bottom border), never filled pills.

Language: character terminal as the interaction voice, pixel marks as the identity. Status reads `[READY]` `[RUN]` `[DONE]` `[FAIL]` followed by Chinese, so scanning uses the bracket token and comprehension uses the Chinese. Panel titles carry two-digit numbers (01 输入 … 06 视角图集). The wordmark is a 12×12 pixel octahedron drawn as crisp rectangles, not a font glyph or emoji. The octahedral frame navigator is the one signature graphic: 64 cells laid out as a diamond by (i−j, i+j−7), active cells outlined by blend weight.

## Browser surfaces

Selection `--accent` at 30%. Scrollbar thumbs `--line`, track transparent. Focus-visible ring everywhere. Caret `--accent`.

## States

Empty (drop target), loading (bar + percentage), done (stat row + stage glow), error (inline strip with recovery). Disabled controls at 40% opacity, no pointer events.
