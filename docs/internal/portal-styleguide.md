# Portal UI header and section conventions

This is the initial shared convention for portal page structure. It keeps page hierarchy visible
without turning every section into a card.

## Page shell

Use the shared classes from `portal/shared/base.css`:

```html
<main class="inner portal-page">
  <header class="portal-page-header">
    <h1>Page title</h1>
  </header>
  <section class="portal-section" aria-labelledby="section-title">
    <header class="portal-section-head"><h2 id="section-title">Section title</h2></header>
    <!-- section content -->
  </section>
</main>
```

- One `h1` names the page. Keep the page header compact and omit a subtitle when the page's
  sections provide enough context.
- Each major section uses `portal-section`, with `portal-section-head` for its `h2`.
- Adjacent sections are separated by a horizontal rule; major sections do not receive their own
  background, border, or rounded-card treatment.
- Use `portal-section-description` for muted supporting copy and keep section actions in the
  heading or at the end of the section, aligned to the right on larger screens.
- Use `panel` only for a deliberately elevated component such as a data card, dialog body, or
  dense tool surface—not as the default wrapper for every page section.

Settings is the first page using this convention. Existing page-specific dashboard compositions
can migrate incrementally when their hierarchy is next touched; this guide is the shared target,
not a reason to rewrite unrelated layouts.

## Type and spacing scale

Every font size and every padding, margin, and gap in portal CSS comes from the tokens in
`portal/shared/base.css`, never a bare px value. `scripts/test/portal-style-scale-check.mjs`
fails the test run on a raw **px** value in those properties. A size the scale deliberately doesn't
cover gets an entry in that script's `ALLOWED` list: one property and value, with its reason.
1px hairlines and layout sizes above 48px stay raw.

The check reads px only. Spacing written in `em` in `portal/shared/markdown.css` scales with the
text it surrounds and stays as is. The remaining `rem` and `em` spacing elsewhere predates the scale:
move it to a token when you next touch that rule.

### Type

| Token | Size | Use for |
| --- | --- | --- |
| `--text-3xs` | 10px | Glyphs inside small icon badges only, never running text |
| `--text-2xs` | 14px | Fine print: timestamps, meta rows, badges, chips, code inside meta |
| `--text-xs` | 15px | Secondary text: labels, table cells, descriptions under an item |
| `--text-sm` | 17px | Body: card text, list items |
| `--text-md` | 18px | Card and item titles, navigation |
| `--text-lg` | 22px | Section headings, drawer and dialog titles |
| `--text-xl` | 26px | Page headings |

### Spacing (4px grid)

| Token | Size | Use for |
| --- | --- | --- |
| `--space-3xs` | 2px | Hairline gaps: badge insets, stacked meta lines |
| `--space-2xs` | 4px | Inside a control or chip; between an icon and its label |
| `--space-xs` | 8px | Between items in a row or list; padding of small controls |
| `--space-sm` | 12px | Padding inside a card or row; gaps between cards |
| `--space-md` | 16px | Panel padding; space under a section heading |
| `--space-lg` | 24px | Between sections |
| `--space-xl` | 32px | Page gutters and large panel padding |
| `--space-2xl` | 48px | Splash and empty-state breathing room |

- Inside a card, use the smaller step: `--space-xs` between lines and `--space-sm` for padding.
  Between cards, use `--space-sm`; between sections, `--space-lg`.
- A negative margin that bleeds past a container's padding uses the same token as that padding,
  as `calc(-1 * var(--space-…))`, so the two stay equal if the scale is retuned.
