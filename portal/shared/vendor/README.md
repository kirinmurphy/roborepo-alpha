# Vendored dependencies

## mermaid.min.js

Version 11.16.0, from `npm pack mermaid@11.16.0` (`dist/mermaid.min.js`), MIT licensed
(see `mermaid.LICENSE.txt`). Vendored rather than loaded from a CDN so diagram
rendering works fully offline on this loopback-only portal; see
`portal/shared/markdown-mermaid.js`.

To upgrade: `npm pack mermaid@<version>`, extract, copy `dist/mermaid.min.js` and `LICENSE` here,
update this note.
