import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";

/** Everything here is invented. Never add a real statement to this repo. */
export const REPLY = {
  currency: "USD",
  bank_name: "Example Bank",
  account_holder_name: "Sample Bakery LLC",
  period_start_date: "2026-01-01",
  period_end_date: "2026-01-31",
  accounts: [
    {
      account_name: "Business Checking",
      account_number: "****0001",
      starting_balance: 1000,
      ending_balance: 1249.75,
      transactions: [
        { date: "2026-01-05", description: "Card deposit", amount: 500.25 },
        { date: "2026-01-09", description: "Check #1234", amount: -200.5 },
        { date: "2026-01-20", description: "Wire transfer fee", amount: -50 },
      ],
    },
  ],
};

const LINES: [string, string, string, string][] = [
  ["Example Bank account statement", "", "", ""],
  ["Sample Bakery LLC, Business Checking ****0001", "", "", ""],
  ["Statement period 2026-01-01 to 2026-01-31", "", "", ""],
  ["Beginning balance", "", "", "1,000.00"],
  ["Date", "Description", "Debit", "Credit"],
  ["01/05", "Card deposit", "", "500.25"],
  ["01/09", "Check 1234", "200.50", ""],
  ["01/20", "Wire transfer fee", "50.00", ""],
  ["Ending balance", "", "", "1,249.75"],
];
const COLUMNS = [50, 130, 330, 430];

export async function textPdf(options: { producer?: string; lines?: string[] } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const rows = options.lines?.map((l) => [l]) ?? LINES;
  // Drawn column by column, so file order differs from reading order.
  COLUMNS.forEach((x, c) =>
    rows.forEach((row, r) => row[c] && page.drawText(row[c], { x, y: 740 - r * 20, size: 10, font })),
  );
  if (options.producer) doc.setProducer(options.producer);
  return doc;
}

export async function addScanPage(doc: PDFDocument) {
  const canvas = createCanvas(850, 1100);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 850, 1100);
  ctx.fillStyle = "black";
  ctx.fillRect(100, 100, 300, 40);
  const image = await doc.embedPng(await canvas.encode("png"));
  doc.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  return doc;
}
