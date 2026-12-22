import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { inspectPdf, readText, renderPages } from "@/lib/pdf";
import { addScanPage, textPdf } from "./fixtures";

describe("pdf", () => {
  it("reads a text statement in visual order with columns apart", async () => {
    const bytes = await (await textPdf()).save();
    expect(await inspectPdf(bytes)).toEqual({ pages: 1, modality: "TEXT", authenticity: [] });
    expect(await readText(bytes)).toMatch(/01\/09 +Check 1234 {4}200\.50\n01\/20/);
  });
  it("sends scans and unreadable text to the image path", async () => {
    const scan = await (await addScanPage(await PDFDocument.create())).save();
    expect(await inspectPdf(scan)).toMatchObject({ modality: "IMAGES", authenticity: [] });
    const noise = await (await textPdf({ lines: Array(20).fill("qx zvw kjh ppl wqz mnb") })).save();
    expect((await inspectPdf(noise)).modality).toBe("IMAGES");
  });
  it("flags editors and pasted-in images", async () => {
    const bytes = await (await addScanPage(await textPdf({ producer: "iLovePDF" }))).save();
    expect((await inspectPdf(bytes)).authenticity.map((s) => s.type)).toEqual([
      "EDITOR_PRODUCER", "IMAGE_EMBEDDED_TRANSACTIONS",
    ]);
  });
  it("renders PNG pages within the size cap", async () => {
    const [page] = await renderPages(await (await textPdf()).save());
    const png = Buffer.from(page, "base64");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(20)).toBe(2000);
    expect(png.length).toBeGreaterThan(20_000);
  });
  it("rejects broken and very long files", async () => {
    await expect(inspectPdf(Buffer.from("%PDF-1.7 broken"))).rejects.toMatchObject({ code: "INVALID_PDF" });
    const long = await PDFDocument.create();
    for (let i = 0; i < 61; i++) long.addPage();
    await expect(inspectPdf(await long.save())).rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
  });
});
