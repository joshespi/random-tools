# Refactor plans: retheme follow-ups

## 1. Semantic color tokens instead of overriding `zinc`

**Why**: The copper/blue-gray retheme redefines Tailwind's `zinc` scale in `tailwind.config.js` with blue-gray values. Class names like `bg-zinc-800` no longer describe the color, and the palette lives in two places: Tailwind config and the CSS vars in `src/assets/input.css` `:root` (`--canvas` = zinc-950, `--panel` = zinc-925, `--ink` = zinc-100, `--muted` = zinc-400, `--copper` = copper-400).

**Where**:
- `tailwind.config.js` (`theme.extend.colors.zinc`, `copper`)
- `src/assets/input.css` (`:root` vars, plus hard-coded hexes such as `#233342`, `#303030`, `#203140`, `#2f3537`, `#5c5147`, `#405563`, `#213340`, `#425565`, `#718898`)
- Every page: `src/{index,picker,passphrase,keygen,tip,dice,coin,meme}.php`, `src/includes/header.php` (JS-built class strings too)
- Inline hexes: `style="background:#223241;"` in `dice.php` and `tip.php`; die and coin gradients in `dice.php` and `coin.php`; `src/sw.js` offline page

**Proposed approach**:
- Define the palette once as CSS vars in `:root`, and point Tailwind colors at them (e.g. `surface: 'var(--panel)'`, or the `rgb(var(--x) / <alpha-value>)` form, which keeps `/60`-style opacity working).
- Use semantic names: `canvas`, `surface`, `surface-raised`, `line`, `ink`, `muted`, `accent` (copper), `danger` (red).
- Replace `zinc-*` and `copper-*` usages page by page. Restore stock `zinc` (or remove it).

**Risks / open questions**:
- Opacity modifiers (`bg-copper-950/60`) need the channel-var form.
- Classes are built in JS template strings (`meme.php`, `picker.php`, `coin.php`, `header.php`), so Tailwind content scanning must still see full class names.
- `sw.js` can't use CSS vars from app.css; keep its literals in sync or accept the drift.
- Large churn diff, so do it in one dedicated change with a visual pass over every tool.

**Suggested scope**: In: color tokens, Tailwind config, class renames on all pages, inline hex cleanup. Out: layout, typography, new visual design.

## 2. Panel shadow keyed off a utility-class combination

**Why**: `input.css` has `.bg-zinc-925.rounded-xl { box-shadow: 0 4px 16px #08111a30; }`. That styles panels by matching two unrelated utilities (23 elements across 9 files). Renaming either class (as refactor 1 will) silently drops the shadow, and any element that happens to have both classes gets it.

**Where**: `src/assets/input.css`; panel elements in `src/*.php` that have `bg-zinc-925 ... rounded-xl`.

**Proposed approach**: Add a `panel` component class (`@layer components { .panel { ... } }`) carrying the background, border, radius and shadow, and use it on those elements. Alternatively, add a `boxShadow.panel` entry to the Tailwind theme and the `shadow-panel` utility.

**Risks / open questions**: Some `bg-zinc-925 rounded-xl` elements may not be meant as panels; check each one. Best done together with refactor 1.

**Suggested scope**: In: the selector and the panel markup. Out: other component extraction.
