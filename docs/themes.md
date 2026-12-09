# Themes and appearance

How Drydock looks: one set of choices, kept in the library (`library.yaml`, `appearance`), so every device looks the same; only "Match this device" differs per device.

## The choices

`Appearance` (`sdk/src/themes.ts`):

| Field | Values | Meaning |
|---|---|---|
| `theme` | a theme id | the colours everything is drawn in |
| `mode` | `system`, `dark`, `light` | light or dark; `system` follows each device. A one-scheme theme ignores it |
| `accent` | `#rrggbb` or `null` | buttons, links, switches, focus ring; `null` is the theme's own. Status colours (green, amber, red) never change |
| `font` | `theme`, `sans`, `mono` | the theme's font, the system font, or monospace everywhere |
| `corners` | `theme`, `rounded`, `square` | square sets every radius to 0 |

API: `appearance.get` → `{ appearance, themes }` (also allowed for paired phones); `appearance.set` takes a partial change and refuses a theme that is not there or has no valid tokens. The legacy `themes.use` / `theme` field stays in step with `appearance.theme`.

## Themes

Built in (`BUILTIN_THEMES`): **Drydock** (the default greys, light and dark), **Midnight** (deep blue, dark), **Terminal** (green on black, monospace, square, dark), **ANSI** (a dark editor with the 16 terminal colours as `--ansi-0`…`--ansi-15`, cyan accent), **Paper** (warm, light), **High contrast** (both). Every built-in theme's text and muted text reach WCAG AA (4.5:1) on its background; `test/appearance.test.ts` checks it.

A package can add one with a `theme/tokens.json` (`{ all, light, dark }`, CSS custom properties without `--`); it is listed beside the built-in ones as an add-on theme. Values are checked: a token that could break out of CSS is refused and the theme shows why it cannot be used.

## How a client draws it

`resolveAppearance(appearance, themes, deviceDark)` → `{ theme, scheme, tokens, corners }`: the theme's tokens for the scheme, then the accent (`accentTokens`: accent, readable accent ink by luminance, ring, `switch-on`), the font and the radius. The shell (`shell/src/lib/appearance.ts`) writes them as `:root:root { --x: … }`, sets `data-theme` and `data-corners` on `<html>`, caches the last look in localStorage so a reload paints it before the daemon answers, and redraws on library changes and when the device switches light/dark.

Package pages in frames get the same tokens with `init` (docs/base-system.md).

## Where the user changes it

Settings › Appearance: theme cards drawn as small previews, Light or dark, accent swatches plus a colour of your own, font and corners, a preview strip, and "Back to the default look". The sidebar's light/dark button and the command palette switch the scheme when the theme has both.
