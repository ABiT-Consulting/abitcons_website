import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const fontkit = require("./vendor/support-pdf/fontkit.cjs");
const bidi = require("./vendor/support-pdf/bidi.cjs")();
const { PDFHexString, PDFName, PDFOperator, beginText, endText, setFontAndSize,
  setTextMatrix, showText, setFillingColor } = require("./vendor/devpulse/pdf-lib.cjs");

const root = new URL("./vendor/support-pdf/", import.meta.url);
const resources = [
  ["latin", "NotoSans-Regular.ttf", "b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5"],
  ["latinBold", "NotoSans-Bold.ttf", "c976e4b1b99edc88775377fcc21692ca4bfa46b6d6ca6522bfda505b28ff9d6a"],
  ["arabic", "NotoNaskhArabic-Regular.ttf", "2f4b88e6ee50fa82c617e2d1d4ba18281cb1c6cd71c3af3ec64970c23995db4b"],
  ["arabicBold", "NotoNaskhArabic-Bold.ttf", "7432f2350487d9f784b47a24526d9fc48f2712bb6c2ff602898b104b0c26ee80"],
];
const failure = message => Object.assign(new Error(message), { status: 422, code: "PDF_EXPORT_UNAVAILABLE" });
const segmenter = new Intl.Segmenter("ur", { granularity: "grapheme" });
let bytesPromise;
const loadFonts = () => bytesPromise ||= Promise.all(resources.map(async ([key, file, hash]) => {
  const bytes = await readFile(new URL(file, root));
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw failure("Approved PDF font integrity check failed.");
  return [key, bytes];
})).catch(error => { bytesPromise = undefined; throw error; });

function safeText(value) {
  const text = String(value ?? "");
  // Joining controls are valid Arabic spelling. Direction overrides/isolation and other
  // hidden controls are not accepted as report labels: never silently remove/reorder them.
  if (text.length > 8192 || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(text) ||
      /[\ud800-\udfff]/u.test(text.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ""))) {
    throw failure("This report contains an unsupported control character or an oversized PDF label. UTF-8 CSV remains available.");
  }
  return text;
}

/**
 * Render shaped glyphs, not Unicode code units. Full bundled TrueType fonts retain
 * native glyph IDs; per-glyph text matrices preserve GPOS mark/kerning offsets.
 * Unicode /ActualText carries the original logical line for extraction/accessibility.
 * This is not a claim of PDF/UA or support for scripts outside the approved fonts.
 */
export async function createSupportPdfText(pdf) {
  pdf.registerFontkit(fontkit);
  const fonts = Object.fromEntries(await Promise.all((await loadFonts()).map(async ([key, bytes]) => [
    key, { key, source: fontkit.create(bytes), pdf: await pdf.embedFont(bytes, { subset: false }) },
  ])));
  const fontKeys = new WeakMap();
  const keyFor = (page, font) => {
    let keys = fontKeys.get(page);
    if (!keys) { keys = new Map(); fontKeys.set(page, keys); }
    if (!keys.has(font.key)) keys.set(font.key, page.node.newFontDictionary(font.pdf.name, font.pdf.ref));
    return keys.get(font.key);
  };
  function paragraphModel(text, bold) {
    const embedding = bidi.getEmbeddingLevels(text);
    let previous = "latin";
    const clusters = Array.from(segmenter.segment(text), ({ segment, index }) => {
      let family = /[\p{Script_Extensions=Arabic}\u200c\u200d]/u.test(segment) ? "arabic" :
        /^\s+$/u.test(segment) ? previous : "latin";
      if (!/^\s+$/u.test(segment)) previous = family;
      const font = fonts[family + (bold ? "Bold" : "")];
      for (const ch of segment) {
        const cp = ch.codePointAt(0);
        if (![0x200c, 0x200d].includes(cp) && !font.source.hasGlyphForCodePoint(cp)) {
          throw failure("The approved PDF fonts do not cover U+" + cp.toString(16).toUpperCase().padStart(4, "0") + ". UTF-8 CSV remains available.");
        }
      }
      return { text: segment, start: index, end: index + segment.length, font, level: embedding.levels[index] };
    });
    return { text, embedding, clusters, rtl: Boolean(embedding.paragraphs[0]?.level & 1) };
  }
  function shape(model, from, to, size) {
    const { text, embedding, clusters } = model;
    const selected = clusters.slice(from, to);
    if (!selected.length) return { text: "", runs: [], width: 0, advance: 0, left: 0, ascent: size, descent: size * .3, rtl: model.rtl };
    const start = selected[0].start, end = selected.at(-1).end;
    const mirrored = bidi.getMirroredCharactersMap(text, embedding, start, end - 1);
    const logicalRuns = [];
    for (const cluster of selected) {
      let run = logicalRuns.at(-1);
      if (!run || run.font !== cluster.font || run.level !== cluster.level) {
        run = { start: cluster.start, end: cluster.end, font: cluster.font, level: cluster.level, text: "" };
        logicalRuns.push(run);
      }
      for (let i = cluster.start; i < cluster.end; i++) run.text += mirrored.get(i) || text[i];
      run.end = cluster.end;
    }
    const ordered = bidi.getReorderedIndices(text, embedding, start, end - 1).slice(start, end);
    const ranks = new Map(ordered.map((index, rank) => [index, rank]));
    const visualRuns = logicalRuns.sort((a, b) =>
      Math.min(ranks.get(a.start), ranks.get(a.end - 1)) - Math.min(ranks.get(b.start), ranks.get(b.end - 1)));
    let advance = 0, inkMin = 0, inkMax = 0, ascent = size, descent = size * .3;
    const runs = visualRuns.map(run => {
      const isArabic = run.font.key.startsWith("arabic");
      const shaped = run.font.source.layout(run.text, [], isArabic ? "arab" : undefined,
        isArabic ? "URD " : undefined, run.level & 1 ? "rtl" : "ltr");
      const scale = size / run.font.source.unitsPerEm;
      const glyphs = [];
      for (let i = 0; i < shaped.glyphs.length; i++) {
        const glyph = shaped.glyphs[i], position = shaped.positions[i];
        if (glyph.id === 0) throw failure("A report glyph could not be shaped by the approved PDF fonts.");
        const x = advance + position.xOffset * scale, y = position.yOffset * scale;
        const box = glyph.bbox;
        inkMin = Math.min(inkMin, x + box.minX * scale);
        inkMax = Math.max(inkMax, x + box.maxX * scale);
        ascent = Math.max(ascent, y + box.maxY * scale);
        descent = Math.max(descent, -(y + box.minY * scale));
        glyphs.push({ id: glyph.id, x, y });
        advance += position.xAdvance * scale;
      }
      return { font: run.font, text: run.text, level: run.level, glyphs };
    });
    const width = Math.max(advance, inkMax) - inkMin;
    if (![width, advance, ascent, descent].every(Number.isFinite) || width < 0) throw failure("PDF text metrics are unavailable.");
    return { text: text.slice(start, end), runs, width, advance, left: -inkMin, ascent, descent, rtl: model.rtl };
  }
  function layout(value, { size = 9, bold = false, width = 520 } = {}) {
    if (!(size > 0 && size <= 40 && width > 0 && width <= 550)) throw failure("Invalid PDF text layout.");
    const original = safeText(value), lines = [];
    for (const paragraph of original.split("\n")) {
      const model = paragraphModel(paragraph, bold);
      if (!model.clusters.length) { lines.push(shape(model, 0, 0, size)); continue; }
      let from = 0;
      while (from < model.clusters.length) {
        // Binary search avoids quadratic scanning of long uninterrupted identifiers.
        let low = from + 1, high = model.clusters.length, best = from;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          if (shape(model, from, mid, size).width <= width + .001) { best = mid; low = mid + 1; }
          else high = mid - 1;
        }
        if (best === from) throw failure("A report grapheme is too wide for the PDF page.");
        if (best < model.clusters.length) {
          for (let i = best; i > from + 1; i--) {
            if (/\s$/u.test(model.clusters[i - 1].text)) { best = i; break; }
          }
        }
        const line = shape(model, from, best, size);
        line.size = size;
        line.height = Math.max(size * 1.7, line.ascent + line.descent + 4);
        lines.push(line); from = best;
      }
    }
    if (lines.length > 1500) throw failure("Narrow the report filters before PDF export.");
    return { original, lines, size, width, height: lines.reduce((n, line) => n + (line.height || size * 1.7), 0) };
  }
  function drawLine(page, line, { x, y, size = line.size || 9, color, width = 520, align = "auto" }) {
    const right = align === "right" || align === "auto" && line.rtl;
    const start = x + (right ? width - line.width : 0) + line.left;
    page.pushOperators(PDFOperator.of("BDC", [PDFName.of("Span"),
      pdf.context.obj({ ActualText: PDFHexString.fromText(line.text) })]), beginText(), setFillingColor(color));
    for (const run of line.runs) {
      page.pushOperators(setFontAndSize(keyFor(page, run.font), size));
      for (const glyph of run.glyphs) page.pushOperators(
        setTextMatrix(1, 0, 0, 1, start + glyph.x, y + glyph.y),
        showText(PDFHexString.of(glyph.id.toString(16).padStart(4, "0"))),
      );
    }
    page.pushOperators(endText(), PDFOperator.of("EMC"));
  }
  return Object.freeze({ layout, drawLine });
}
