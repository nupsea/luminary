# Design system

Every colour, size, radius and shadow in the UI comes from the token layer in
`frontend/src/index.css` (I-86). Components use roles (`text-ink-2`, `bg-positive-soft`), never hues
(`text-gray-500`, `bg-green-50`). A screen is built from the primitives in
`frontend/src/components/ui/`; the dev-only `/design` route (`src/dev/DesignGallery.tsx`) shows each
one in both themes.

## Enforcement

| Gate | Fails on |
|---|---|
| `frontend/scripts/check-design-tokens.mjs` (`make ci`) | a raw palette class, hex colour, arbitrary font size or spacing, off-scale radius, surface shadow or hand-styled `<button>` beyond a file's count in `design-baseline.json`. A file not listed is allowed none. A count that dropped must be lowered with `--prune` |
| `src/lib/designTokens.test.ts` | a text pair under 4.5:1 or a UI mark under 3:1 against the canvas, in either theme; the right/wrong pair closer than 25 (CIE76) under protanopia, deuteranopia or tritanopia |
| `make ui-snapshots` | nothing by itself: captures every surface in light and dark at 1280 and 390 px, with a keyboard pass that reports focus stops without a visible ring. Each styling PR compares a before and an after set |

## Tokens

Colours are HSL triples on `:root` and `.dark`, mapped to Tailwind in `tailwind.config.cjs`, so
opacity modifiers work (`bg-action/90`).

| Role | Utilities | Use |
|---|---|---|
| Surfaces | `bg-canvas`, `bg-raised`, `bg-sunken`, `bg-rail`, `bg-hover` | page, cards and overlays, wells and inputs, the side rail, hover and selected rows |
| Ink | `text-ink-1`, `text-ink-2`, `text-ink-3` | primary text; secondary text; placeholders and disabled text only (it does not reach 4.5:1) |
| Lines | `border-hairline`, `border-line-strong` | every border; the hovered or emphasised border |
| Action | `bg-action`, `text-action-fg` | the primary button and the selected state of a control |
| Brand, focus | `text-brand`, `ring-focus` | the Luminary accent, sparingly; the focus ring |
| Danger | `bg-danger`, `text-danger-fg` | destructive buttons only |
| Status | `positive`, `negative`, `caution`, `info`, each with `-soft` and `-fg` | the base for marks and dots, `-soft` for a tinted background, `-fg` for text on that background or on a surface |
| Answers | `answer-right`, `answer-wrong`, `answer-partial` (+ `-soft`, `-fg`) | graded answers; right and wrong alias positive and negative |
| Study modes | `mode-recall`, `mode-quiz`, `mode-explain` | the mode marks in Study |
| Charts | `chart-1` to `chart-8` | series, in order. In Recharts use `chartColor(n)`, `CHART_GRID` and `CHART_TICK` from `ui/chart-tooltip.tsx` |
| Reader | `mark-yellow`, `mark-green`, `mark-blue`, `mark-pink`, `paper` | highlight colours; the sepia page |

The shadcn names (`background`, `foreground`, `border`, `primary`, `muted`, `destructive`...) alias
these tokens so older components follow them. New code uses the role names.

### Type

| Class | Size | Use |
|---|---|---|
| `text-eyebrow` / `lum-eyebrow` | 10px, tracked, uppercase | section labels; the floor, nothing smaller |
| `text-caption` | 12px | metadata, badges, hints |
| `text-ui` | 13px | controls, lists, most UI text |
| `text-body` | 14px | paragraphs |
| `text-title` | 15px | card and row titles |
| `text-h3`, `text-h2`, `text-h1` | 18, 20, 30px | dialog titles, section and page headings |

Sans is the system UI face (`--font-sans`); content a user reads at length (reader, notes) is serif
(`--font-serif`). Use `cn()` from `lib/utils` to merge classes: it teaches `tailwind-merge` the type
scale, and plain `tailwind-merge` reads `text-ui` as a colour and drops it.

### Shape and elevation

- Radii: `rounded-sm` (4px) badges, `rounded-md` (6px) buttons and inputs, `rounded-lg` (8px) cards
  and panels, `rounded-xl` (12px) large panels, `rounded-full` pills.
- Surfaces are flat and separated by a hairline. Only what floats over the page (dialogs, sheets,
  popovers, toasts) has a shadow, `shadow-overlay`.
- Focus is one ring for every control (`:focus-visible` in `index.css`). A selected state needs a
  ring or a fill as well as a colour: `shadow-sm` is invisible in dark mode.

## Primitives

| Need | Use | Notes |
|---|---|---|
| A clickable action | `Button` | variants `primary` (one per view), `secondary` (default), `ghost`, `danger`; sizes `sm`, `md`; `kbd` shows a shortcut |
| An icon-only action | `IconButton` | `label` is required: it is the accessible name and the tooltip |
| A status or kind label | `Badge` | `neutral`, `brand`, `info`, `positive`, `negative`, `caution` |
| A toggleable filter | `Chip` | `selected`, optional `count` |
| One of a few exclusive options | `SegmentedControl` | a radio group: Tab enters at the selection, arrows move |
| A count with its noun | `StatPill` | optional `tone` dot and `tip` |
| A message scoped to a section | `Notice` | `caution` (default), `negative`, `positive`, `info`; an `action` slot for Retry |
| Loading | `Skeleton` | in place of the content, never a page-blocking spinner |
| Nothing to show | `EmptyState` | icon, title, hint, optional action |
| A section title | `SectionHeading`, `Eyebrow` | |
| Progress toward a value | `Progress` | `action`, `positive`, `caution` |
| Form fields | `Input`, `Textarea`, `Select` | label each one |
| A modal decision | `Dialog` | scrolls inside a 16px margin on a phone |
| A side panel or drawer | `Sheet` | traps focus and closes on Escape |
| A hint on hover or focus | `Tooltip` | 600ms on hover, immediate on keyboard focus |
| A key name | `Kbd` | |

## Phone width

Below 640px (`max-sm:`) a screen shows only what a phone user needs: no desk furniture, side rails
or desktop-only host warnings. Review every 390px snapshot for it.

## Colours that stay literal

These are data or media, not UI:

- Graph entity and edge colours on the canvas (17 entity types against 8 chart tokens).
- Collection swatches, which are stored with the collection.
- Black scrims behind media and the video letterbox.
- QR codes, through `--lum-qr-dark` and `--lum-qr-light`: the same in both themes, because a
  camera reads dark modules on a light ground.

## Constraints

- `tailwindcss-animate` is not installed: `animate-in`, `fade-in-*` and `slide-in-*` classes do
  nothing.
- Tailwind 3.4: no `border-current/20`-style opacity on `currentColor`.
