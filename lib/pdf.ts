import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument, OPS, PasswordException } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { AuthenticitySignal, ErrorCode, Modality } from "./types";

const RENDER_DPI = 200;
/** Oversized scans would exceed the model providers' request limits. */
const MAX_LONG_EDGE_PX = 2000;
const MIN_CHARS_PER_PAGE = 100;
const MIN_IMAGE_PX = 400;
export const MAX_PAGES = 60;

/**
 * Every statement prints several of these. If they are missing, the text layer
 * has a broken font map and decodes to noise, so the pages are read as images.
 */
const STATEMENT_WORDS = [
  "balance", "account", "statement", "deposit", "withdrawal", "transaction", "total",
  "date", "credit", "debit", "payment", "check", "interest", "fee",
];
const MIN_STATEMENT_WORDS = 3;

/** Consumer PDF editors. Banks do not generate statements with these. */
const EDITORS = [
  "airslate", "ilovepdf", "smallpdf", "sejda", "pdfescape", "pdffiller", "soda pdf",
  "nitro", "foxit phantom", "pdf editor", "dochub",
];

export class PdfError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

const assets = (dir: string) => path.join(process.cwd(), "node_modules/pdfjs-dist", dir) + path.sep;

async function withDocument<T>(
  bytes: Uint8Array,
  use: (doc: Awaited<ReturnType<typeof getDocument>["promise"]>) => Promise<T>,
): Promise<T> {
  const task = getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer
    cMapUrl: assets("cmaps"),
    standardFontDataUrl: assets("standard_fonts"),
    wasmUrl: assets("wasm"),
    verbosity: 0,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      throw new PdfError(
        error instanceof PasswordException ? "PASSWORD_PROTECTED" : "INVALID_PDF",
      );
    }
    if (doc.numPages > MAX_PAGES) throw new PdfError("TOO_MANY_PAGES");
    return await use(doc);
  } finally {
    await task.destroy();
  }
}

export interface PdfInspection {
  pages: number;
  modality: Modality;
  authenticity: AuthenticitySignal[];
}

export function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  return withDocument(bytes, async (doc) => {
    const texts: string[] = [];
    let imagePages = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const text = await pageText(page);
      texts.push(text);
      if (text.trim().length < MIN_CHARS_PER_PAGE && (await hasLargeImage(page))) imagePages++;
      page.cleanup();
    }

    const authenticity: AuthenticitySignal[] = [];
    const info = (await doc.getMetadata().catch(() => null))?.info as
      | { Producer?: string; Creator?: string }
      | undefined;
    const tool = `${info?.Producer ?? ""} ${info?.Creator ?? ""}`.toLowerCase();
    if (EDITORS.some((name) => tool.includes(name))) {
      authenticity.push({
        type: "EDITOR_PRODUCER",
        severity: "MEDIUM",
        detail: "The file was saved by a consumer PDF editor, not a bank statement generator.",
      });
    }
    // A plain scan has no text pages at all and is not suspicious.
    const textPages = texts.filter((t) => t.trim().length >= MIN_CHARS_PER_PAGE).length;
    if (textPages > 0 && imagePages > 0) {
      authenticity.push({
        type: "IMAGE_EMBEDDED_TRANSACTIONS",
        severity: "HIGH",
        detail: `${imagePages} of ${doc.numPages} page(s) are images while the others are native text.`,
      });
    }

    const all = texts.join("\n");
    const digital = all.trim().length >= MIN_CHARS_PER_PAGE * doc.numPages;
    return {
      pages: doc.numPages,
      modality: digital && isReadable(all) ? "TEXT" : "IMAGES",
      authenticity,
    };
  });
}

export function readText(bytes: Uint8Array): Promise<string> {
  return withDocument(bytes, async (doc) => {
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      pages.push(`--- Page ${n} ---\n${await pageText(await doc.getPage(n))}`);
    }
    return pages.join("\n\n");
  });
}

/** Every page as a base64 PNG. */
export function renderPages(bytes: Uint8Array): Promise<string[]> {
  return withDocument(bytes, async (doc) => {
    const images: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const scale = Math.min(RENDER_DPI / 72, MAX_LONG_EDGE_PX / Math.max(width, height));
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
      images.push((await canvas.encode("png")).toString("base64"));
      page.cleanup();
    }
    return images;
  });
}

type Page = Awaited<
  ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>
>;

/**
 * Rebuilds visual rows from positioned text. File order often interleaves
 * columns, so items are grouped by height on the page and spaced by their gaps,
 * which keeps debit and credit columns apart.
 */
async function pageText(page: Page): Promise<string> {
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const words = items.flatMap((item) => {
    if (!("str" in item) || !item.str.trim()) return [];
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const size = Math.hypot(item.transform[2], item.transform[3]) || 10;
    return [{ x, y, size, width: item.width, text: item.str }];
  });
  words.sort((a, b) => a.y - b.y || a.x - b.x);

  const rows: (typeof words)[] = [];
  for (const word of words) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(word.y - row[0].y) <= Math.min(word.size, row[0].size) * 0.4) row.push(word);
    else rows.push([word]);
  }

  return rows
    .map((row) => {
      row.sort((a, b) => a.x - b.x);
      let line = "";
      let end = 0;
      for (const word of row) {
        const gap = word.x - end;
        if (line) line += gap > word.size * 1.5 ? "    " : gap > word.size * 0.15 ? " " : "";
        line += word.text;
        end = word.x + word.width;
      }
      return line;
    })
    .join("\n");
}

function isReadable(text: string): boolean {
  const words = new Set(text.toLowerCase().match(/[a-z]{3,}/g));
  return STATEMENT_WORDS.filter((w) => words.has(w)).length >= MIN_STATEMENT_WORDS;
}

async function hasLargeImage(page: Page): Promise<boolean> {
  const { fnArray, argsArray } = await page.getOperatorList();
  return fnArray.some((fn, i) => {
    if (fn !== OPS.paintImageXObject) return false;
    const [, width, height] = argsArray[i] as [string, number, number];
    return width >= MIN_IMAGE_PX && height >= MIN_IMAGE_PX;
  });
}
