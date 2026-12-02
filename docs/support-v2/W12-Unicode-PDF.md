# W12 Unicode and Urdu PDF candidate

Package: W12 / TASK-2026-06509; T26. Source change only until the linked Azure run, exported fixture review, installed same-snapshot parity and package acceptance are recorded.

## Scope and behavior

The report renderer still uses the exact existing DevPulse pdf-lib 1.17.1 bundle and the existing immutable authorized report snapshot. Native timing, totals, state reconciliation, Own/Admin authorization and CSV behavior are unchanged.

The renderer now embeds approved Noto Sans and Noto Naskh Arabic regular/bold TrueType fonts from the pinned official Noto repository. Arabic/Urdu shaping uses the official pdf-lib fontkit distribution with OpenType joining, ligature and mark positioning. The bidi-js Unicode algorithm resolves mixed Arabic, Latin identifiers and numeral runs. The renderer positions every shaped glyph using its actual offsets/advances instead of reversing a string or drawing disconnected code points. Logical Unicode is preserved in PDF ActualText marked content. This is not PDF/UA certification.

Long labels wrap on word/grapheme boundaries with measured line height. Arabic paragraphs align right. Repeated page headers/footers and row backgrounds accommodate wrapped content; labels are not silently truncated. The exact original report JSON is still attached, and metadata retains its hash, filters, totals, timezone interpretation, exceptions and reconciliation.

Unsupported glyph coverage, hidden direction overrides, malformed Unicode, excessive labels/pages or invalid font integrity produce the existing explicit PDF_EXPORT_UNAVAILABLE response. UTF-8 CSV remains available. Urdu/Arabic joining controls remain supported; explicit directional controls are rejected visibly rather than silently changed. Unicode support is bounded by the pinned fonts, not a claim of coverage for every world script or emoji.

No HTML, external renderer, remote font service, runtime download, uploaded font parsing or JavaScript PDF action is involved. Files are loaded only from the pinned bundled directory and TrueType hashes are checked before parsing. Full fonts retain original glyph IDs; no glyph-remapping/subsetting is performed.

## Provenance

The manifest at server/vendor/support-pdf/PROVENANCE.json records each official source URL, exact npm version/integrity or Git revision, SHA-256, byte length and license. Upstream fontkit/bidi distribution bytes are unchanged except their CommonJS filename. Full Noto OFL and bidi MIT notices accompany the assets, and fontkit's upstream README declares MIT and documents the API. The unminified fontkit bundle preserves its bundled dependency notices.

Primary implementation references:

- https://github.com/Hopding/pdf-lib/tree/v1.17.1
- https://github.com/Hopding/fontkit/tree/72b8e42bd6a398d496a63a6d483eabeed43861fb
- https://registry.npmjs.org/@pdf-lib/fontkit/1.1.1
- https://github.com/lojjic/bidi-js
- https://registry.npmjs.org/bidi-js/1.0.3
- https://github.com/notofonts/noto-fonts/tree/ffebf8c1ee449e544955a7e813c54f9b73848eac

The vendored font engine contains its upstream parser/decompression support. The application does not expose that support to arbitrary font files. Root npm audit covers npm dependencies, not a security certification of these bundled bytes.

## Azure verification and render review

Prepared focused cases in tests/support-report-pdf.test.mjs cover pinned provenance, real contextual glyph substitutions and combining-mark offsets, mixed Urdu/ERP IDs/numerals, no-loss wrapping, logical ActualText, exact snapshot attachment/metadata, multipage continuation, unsupported/control rejection and PDF-action injection isolation. The prior Unicode422 case in tests/support-time-reports.test.mjs now requires Urdu PDF export and exact metadata parity.

Run only in the authorized Azure pipeline:

1. node --test tests/support-report-pdf.test.mjs tests/support-time-reports.test.mjs tests/support-report-service.test.mjs
2. node scripts/render-support-pdf-fixtures.mjs artifacts/support-pdf-fixtures
3. For every fixture: pdftoppm -r 110 -png fixture.pdf fixture-page
4. For every fixture: pdftotext -raw -enc UTF-8 fixture.pdf fixture.txt
5. Publish the fixture directory and inspect every PNG. Confirm joined readable Urdu, Latin identifiers/numerals, parentheses, visible vowels, exact labels, no clipping/overlap, wrapping/page breaks and matched native totals. Inspect extracted logical text alongside the PDF ActualText and attached snapshot checks.

The fixtures are explicitly synthetic and contain no business records. They are renderer evidence; they do not establish native ERP/device/report workflow acceptance. Production release remains separately approved.

## First Azure checkpoint

Azure build 10763 validated source commit 587be31852ff4aff56d23ded8138de6e5907224b. The integration owner verified TestRun 1001884: 775/775 passed, including the eight focused Unicode PDF cases and the updated report export regression. The overall build failed at fixture tooling because the hosted image lacked pdftoppm/pdftotext. No visual artifact acceptance is claimed from that run. The pipeline owner added conditional installation of official poppler-utils for the next run. Renderer fixture generation, extraction and every-page visual inspection remain pending that run.

## Azure 10765 rendered fixture review

Native Azure build metadata, verified by the root integration owner, binds build 10765 to source commit `911b045a68a703f1804423b0562a94cd8e8bb348`. Artifact 5966 contains all four PDFs and six rendered pages. All six pages were inspected individually: English1, Urdu1, mixed2 and wrapped2. No clipping, overlapping text, missing suffixes or visible joining defects were found. Independent read-only inspection of the produced PDF streams verified exact logical ActualText labels, metadata filters/totals/hash and attached report snapshots for4/4 fixtures. See evidence/azure-10765-pdf-visual-review.json and its Markdown review.

The raw Poppler TXT output reorders RTL runs and adds directional controls, so exact logical label matching fails for3/4 TXT files. The stored PDF ActualText is correct; no silent reversal or normalization was applied. This remains an explicit extraction interoperability limitation, with supported-viewer selection/copy and installed native snapshot parity open. The PDF artifact step succeeded; three unrelated tests in the overall run are tracked separately by the integration owner.

## Acceptance still open

The recorded Azure renderer/visual evidence does not close the package. Installed authorized on-screen/CSV/PDF parity and real report data/device behavior remain W12 acceptance, alongside its separate voice/text/native-report requirements. No package completion follows from font files, source presence or successful build alone.
