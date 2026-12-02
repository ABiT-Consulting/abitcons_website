# Azure 10765 Unicode PDF fixture review

W12 / TASK-2026-06509 — renderer evidence, acceptance still pending.

Source commit: `911b045a68a703f1804423b0562a94cd8e8bb348`. The root integration owner verified this binding against native Azure build 10765 metadata; the fixture manifest itself does not contain the source commit.

Azure artifact **5966** contains **19 files / 4,076,457 bytes**. The downloaded manifest and each PDF hash were verified. Every rendered page was viewed individually at **910 × 1287 pixels**. Detailed file hashes, dimensions and comparisons are recorded in azure-10765-pdf-visual-review.json.

## Observed results

| Fixture | Pages inspected | Native seconds in fixture | Visual result | Logical PDF content |
| --- | ---: | ---: | --- | --- |
| English | 1 | 180 | Pass | Exact labels, totals, filters, hash and attached snapshot |
| Urdu | 1 | 180 | Pass | Exact Urdu/diacritic labels and complete snapshot |
| Mixed | 2 | 720 | Pass | Exact task ID, Urdu numerals, decimal value and mixed labels |
| Wrapped | 2 | 360 | Pass | Complete long labels and both END-OF-LABEL-۱۲۳ suffixes |

The six inspected files are english-page-1.png, urdu-page-1.png, mixed-page-1.png, mixed-page-2.png, wrapped-page-1.png and wrapped-page-2.png.

The Urdu fixture shows contextual joining and visible combining marks. Its Urdu application paragraph aligns right. Mixed content retains TASK-2026-06509, ۱۲۳ and 45.125 without clipping or reordered digits. Wrapped Urdu stays inside the card, spans four lines per application label, preserves its suffix and leaves totals readable. Repeated headers, page numbers and the final evidence area are visible. **No visual renderer defects were observed.**

## Independent logical-content inspection

Read-only Python standard-library inspection decoded the Azure-produced PDF streams and their UTF-16 ActualText spans. It did not import application rendering code or regenerate the PDFs.

For all four PDFs:

- Every expected company/application label matches exact logical Unicode. Wrapped spans concatenate to the original complete label.
- The embedded report JSON matches the complete expected snapshot.
- PDF metadata retains the exact totals, filters and report hash.
- Every expected task ID and the native-total text is present.
- PDF SHA-256 matches the Azure fixture manifest.

The inspection is scoped to this renderer's PDF structure without object streams. It is not a general PDF validator or a PDF/UA certification.

## Raw Poppler TXT interoperability limitation

The Azure pdftotext -raw output matches English labels and every native numeric total. Its Urdu output reverses RTL runs and adds U+202B/U+202C direction controls. Exact logical-label substring matching therefore fails in the Urdu, mixed and wrapped TXT files.

This behavior is consistent with the inspected Poppler TextOutputDev implementation: dumpFragment invokes reorderText for Unicode output, and that function reverses RTL sections and emits direction controls. ActualText remains in the correct logical order inside the PDF. No text was reversed, normalized or overwritten to manufacture a matching result.

Primary references:

- [Poppler TextOutputDev source at pinned revision](https://skia.googlesource.com/third_party/poppler/+/541f0e8aa157f52cedec99bb25b9c2234a6adbb2/poppler/TextOutputDev.cc)
- [PDF Association: ActualText on Span marked content](https://pdfa.org/understanding-pdf-accessibility-techniques/)

**Classification:** visual rendering and exact logical PDF content passed this fixture review. Raw Poppler TXT retains an explicit extraction interoperability limitation. Supported-viewer text selection/copy has not been accepted by this review.

## Acceptance boundary

The Azure PDF generation/rendering step succeeded. The integration owner is addressing three unrelated test failures from build 10765; this document does not call the overall build successful.

These fixtures contain synthetic data. Remaining W12 acceptance includes installed authorized on-screen/CSV/PDF parity using native ERP records, downloaded-PDF text selection/copy in supported desktop/mobile viewers, native report reconciliation and the package's voice/text requirements. Device workflows remain under their applicable packages. This review creates no production deployment or real-recipient messaging approval.
