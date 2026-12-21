/** Tax invoice in the agency's fixed format (landscape): header, customer block, 12-column table, GST bifurcation, terms. */
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { COMPANY, amountInWords } from "./company";
import type { PdfItem, PdfOrder } from "./pdf";
import { round2 } from "./pricing";

/** 15 -> "15", 2.5 -> "2.5" (no ".00" on whole quantities). */
const fmtQty = (n: number) => String(Math.round(Number(n) * 1000) / 1000);

const W = 842;
const H = 595;
const M = 18;
const X0 = M;
const X1 = W - M;
const GREY = "#c8c8c8";

// DejaVu Sans Condensed is bundled because the built-in PDF fonts have no rupee sign.
const FONT_DIR = path.join(process.cwd(), "assets", "fonts");
const REG_FILE = path.join(FONT_DIR, "Invoice-Regular.ttf");
const BOLD_FILE = path.join(FONT_DIR, "Invoice-Bold.ttf");
const hasFonts = fs.existsSync(REG_FILE) && fs.existsSync(BOLD_FILE);
const REG = hasFonts ? "InvR" : "Helvetica";
const BOLD = hasFonts ? "InvB" : "Helvetica-Bold";
const RUPEE = hasFonts ? "\u20B9" : "Rs.";

const COLS = [
  { key: "no", label: "No", w: 28, align: "center" },
  { key: "desc", label: "Description of Product", w: 250, align: "left" },
  { key: "hsn", label: "HSN", w: 52, align: "center" },
  { key: "mrp", label: "MRP", w: 44, align: "right" },
  { key: "qty", label: "Qty", w: 52, align: "right" },
  { key: "kg", label: "Kg", w: 44, align: "right" },
  { key: "rate", label: "Rate", w: 56, align: "right" },
  { key: "free", label: "Free", w: 36, align: "right" },
  { key: "disc", label: "D%", w: 44, align: "right" },
  { key: "amount", label: "Amount", w: 80, align: "right" },
  { key: "gst", label: "GST%", w: 56, align: "center" },
  { key: "total", label: "T. Amount", w: 64, align: "right" },
] as const;
const COL_X = COLS.reduce<number[]>((xs, c, i) => [...xs, i === 0 ? X0 : xs[i - 1] + COLS[i - 1].w], []);

const plain = (n: number) => String(round2(n));
const rupee = (n: number) => `${RUPEE}${n.toFixed(2)}`;
const gstRate = (i: PdfItem) => round2(i.cgstRate + i.sgstRate + i.igstRate);

function dateTime(d: Date) {
  const s = d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour12: false });
  return s.replace(",", "");
}

interface Group { rate: number; taxable: number; cgst: number; sgst: number; igst: number }

function gstGroups(items: PdfItem[]): Group[] {
  const map = new Map<number, Group>();
  for (const i of items) {
    const rate = gstRate(i);
    const g = map.get(rate) ?? { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    g.taxable += i.amount;
    g.cgst += i.cgstAmount;
    g.sgst += i.sgstAmount;
    g.igst += i.igstAmount;
    map.set(rate, g);
  }
  return [...map.values()].sort((a, b) => a.rate - b.rate);
}

export function renderInvoicePdf(o: PdfOrder): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [W, H], margin: 0 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    if (hasFonts) {
      doc.registerFont("InvR", REG_FILE);
      doc.registerFont("InvB", BOLD_FILE);
    }

    doc.lineWidth(0.7).strokeColor("#000").fillColor("#000");
    const text = (s: string, x: number, y: number, w: number, size = 8.5, bold = false, align: "left" | "right" | "center" = "left") => {
      doc.font(bold ? BOLD : REG).fontSize(size).text(s, x, y, { width: w, align, lineBreak: false });
    };
    const hline = (y: number, xa = X0, xb = X1) => doc.moveTo(xa, y).lineTo(xb, y).stroke();
    const vline = (x: number, ya: number, yb: number) => doc.moveTo(x, ya).lineTo(x, yb).stroke();
    const shade = (x: number, y: number, w: number, h: number) => {
      doc.save().rect(x, y, w, h).fill(GREY).restore();
      doc.fillColor("#000");
    };

    // ---- Bottom block sizes (needed to paginate the item rows) ----
    const groups = gstGroups(o.items);
    const BIF_ROW = 14;
    const bifH = Math.max(7 * BIF_ROW, (3 + groups.length) * BIF_ROW);
    const WORDS_H = 16;
    const TERMS_H = 62;
    const blockH = WORDS_H + bifH + TERMS_H;
    const blockTop = H - M - blockH;

    // ---- Page top: header, customer block, table header ----
    const HEADER_H = 60;
    const CUST_TOP = M + HEADER_H;
    const CUST_H = 108;
    const TABLE_TOP = CUST_TOP + CUST_H;
    const HEAD_ROW_H = 16;
    const ROWS_TOP = TABLE_TOP + HEAD_ROW_H;

    // Order PDFs (not tax invoices) get a large, faint diagonal "ORDER DETAILS" behind the content.
    const watermark = () => {
      if (o.title !== "ORDER DETAILS") return;
      doc.save();
      doc.rotate(-28, { origin: [W / 2, H / 2] });
      doc.font(BOLD).fontSize(96).fillColor("#000").fillOpacity(0.06)
        .text("ORDER DETAILS", 0, H / 2 - 48, { width: W, align: "center", lineBreak: false });
      doc.restore();
      doc.fillColor("#000").fillOpacity(1);
    };

    const drawTop = () => {
      watermark();
      text(COMPANY.name, X0 + 8, M + 16, 300, 24, true);
      COMPANY.addressLines.forEach((l, i) => text(l, 330, M + 16 + i * 14, 280, 9));
      const rx = 628;
      const rw = X1 - 8 - rx;
      text(`GSTIN No: ${COMPANY.gstin}`, rx, M + 10, rw, 9, true, "right");
      text(`STATE CODE: ${COMPANY.stateCode}`, rx, M + 24, rw, 9, false, "left");
      text(o.title, rx, M + 24, rw, 11, true, "right");
      text("(Original For Buyer's)", rx, M + 42, rw, 8, false, "right");
      hline(CUST_TOP);

      // Customer
      const c = o.customer;
      const c2 = X0 + 380;
      const c3 = X0 + 600;
      doc.font(BOLD).fontSize(9);
      text(c.name, X0 + 8, CUST_TOP + 6, 360, 9, true);
      c.addressLines.forEach((l, i) => text(l, X0 + 8, CUST_TOP + 19 + i * 11.5, 360, 8.5));
      text(`Party Name: ${c.contactPerson ?? ""}`, X0 + 8, CUST_TOP + CUST_H - 28, 360, 8.5);
      text(`(M): ${c.phone}`, X0 + 8, CUST_TOP + CUST_H - 16, 360, 8.5);
      const mid = [
        `GSTIN: ${c.gst ?? ""}`, `PAN NO: ${c.pan ?? ""}`, `State Code: ${c.stateCode ?? ""}`,
        `Salesperson: ${o.salesperson.name}`, `(M): ${o.salesperson.phone}`,
      ];
      mid.forEach((l, i) => text(l, c2 + 8, CUST_TOP + 6 + i * 13, c3 - c2 - 12, 8.5));
      const meta = [
        `${o.title === "TAX INVOICE" ? "Invoice No" : "Order No"}: ${o.number}`, `Date: ${dateTime(o.date)}`, "P.O. No: 0", `Date: ${dateTime(o.date)}`, "Prcl:",
      ];
      meta.forEach((l, i) => text(l, c3 + 8, CUST_TOP + 6 + i * 13, X1 - c3 - 12, 8.5));
      vline(c2, CUST_TOP, TABLE_TOP);
      vline(c3, CUST_TOP, TABLE_TOP);
      hline(TABLE_TOP);

      // Table header
      shade(X0, TABLE_TOP, X1 - X0, HEAD_ROW_H);
      COLS.forEach((col, i) => text(col.label, COL_X[i] + 2, TABLE_TOP + 4, col.w - 4, 8, true, col.align));
      hline(ROWS_TOP);
    };

    const finishPage = (bottom: number) => {
      COL_X.slice(1).forEach((x) => vline(x, TABLE_TOP, bottom));
      doc.rect(X0, M, X1 - X0, H - 2 * M).stroke();
    };

    // ---- Item rows ----
    drawTop();
    let y = ROWS_TOP;
    doc.font(REG).fontSize(8.5);
    o.items.forEach((item, idx) => {
      const rowH = Math.max(14, doc.font(REG).fontSize(8.5).heightOfString(item.name, { width: COLS[1].w - 6 }) + 5);
      if (y + rowH > H - M) {
        finishPage(H - M);
        doc.addPage({ size: [W, H], margin: 0 });
        drawTop();
        y = ROWS_TOP;
      }
      const gst = gstRate(item);
      const total = item.amount + item.cgstAmount + item.sgstAmount + item.igstAmount;
      const cells: Record<(typeof COLS)[number]["key"], string> = {
        no: String(idx + 1),
        desc: item.name,
        hsn: item.hsnCode ?? "",
        mrp: item.mrp.toFixed(1),
        qty: fmtQty(item.quantity),
        kg: (item.quantity * item.weightKg).toFixed(2),
        rate: item.unitPrice.toFixed(3),
        free: fmtQty(item.free),
        disc: item.discountPercent.toFixed(2),
        amount: rupee(item.amount),
        gst: `GST ${gst}%`,
        total: rupee(total),
      };
      COLS.forEach((col, i) => {
        if (col.key === "desc") {
          doc.font(REG).fontSize(8.5).text(cells.desc, COL_X[i] + 3, y + 3, { width: col.w - 6, align: "left" });
        } else {
          text(cells[col.key], COL_X[i] + 2, y + 3, col.w - 4, 8.5, false, col.align);
        }
      });
      y += rowH;
    });

    // The totals block always sits at the bottom of the last page; start a new page if the rows reach into it.
    if (y > blockTop) {
      finishPage(H - M);
      doc.addPage({ size: [W, H], margin: 0 });
      drawTop();
    }
    finishPage(blockTop);

    // ---- Amount in words ----
    hline(blockTop);
    text(amountInWords(o.grandTotal), X0 + 8, blockTop + 4, 600, 9, true);
    const bifTop = blockTop + WORDS_H;
    hline(bifTop);

    // ---- GST bifurcation (left), Total qty / kg (middle), totals (right) ----
    const bc = [70, 95, 66, 66, 66, 67];
    const bx = bc.reduce<number[]>((xs, w, i) => [...xs, i === 0 ? X0 : xs[i - 1] + bc[i - 1]], []);
    const leftEnd = X0 + bc.reduce((a, b) => a + b, 0);
    const rightX = X1 - 204;
    const cell = (s: string, i: number, row: number, bold = false, align: "left" | "right" | "center" = "right") =>
      text(s, bx[i] + 2, bifTop + row * BIF_ROW + 3, bc[i] - 6, 8.5, bold, align);

    text("GST BIFURCATION", bx[0] + 4, bifTop + 3, 200, 8.5, true);
    ["Tax", "Taxable Value", "CGST", "SGST", "IGST", "Total"].forEach((h, i) => cell(h, i, 1, true, i === 0 ? "left" : "right"));
    const money = (n: number) => (n ? plain(n) : "");
    groups.forEach((g, r) => {
      cell(`GST ${g.rate}%`, 0, 2 + r, false, "left");
      cell(plain(g.taxable), 1, 2 + r);
      cell(money(g.cgst), 2, 2 + r);
      cell(money(g.sgst), 3, 2 + r);
      cell(money(g.igst), 4, 2 + r);
      cell(plain(g.cgst + g.sgst + g.igst), 5, 2 + r);
    });
    const totalRow = 2 + groups.length;
    cell("Total", 0, totalRow, true, "left");
    cell(plain(o.taxable), 1, totalRow, true);
    cell(money(o.cgst), 2, totalRow, true);
    cell(money(o.sgst), 3, totalRow, true);
    cell(money(o.igst), 4, totalRow, true);
    cell(plain(o.cgst + o.sgst + o.igst), 5, totalRow, true);
    for (let r = 1; r <= totalRow; r++) hline(bifTop + r * BIF_ROW, X0, leftEnd);
    hline(bifTop + (totalRow + 1) * BIF_ROW, X0, leftEnd);
    bx.slice(1).forEach((x) => vline(x, bifTop + BIF_ROW, bifTop + (totalRow + 1) * BIF_ROW));

    const totalQty = o.items.reduce((t, i) => t + i.quantity, 0);
    const totalKg = o.items.reduce((t, i) => t + i.quantity * i.weightKg, 0);
    text("Total Qty. / KG", leftEnd + 6, bifTop + 3, rightX - leftEnd - 12, 8.5, true);
    text(`${fmtQty(totalQty)} / ${totalKg.toFixed(2)}`, leftEnd + 6, bifTop + BIF_ROW + 3, rightX - leftEnd - 12, 8.5);

    const totals: [string, string][] = [
      ["Total Amount Before Tax", plain(o.taxable)],
      ["Add : CGST", money(o.cgst)],
      ["Add : SGST", money(o.sgst)],
      ["Add : IGST", money(o.igst)],
      ["Total Tax Amount GST:", plain(o.cgst + o.sgst + o.igst)],
      ["Round Off:", o.roundOff.toFixed(2)],
      ["Net Amount", o.grandTotal.toFixed(2)],
    ];
    shade(rightX, bifTop + 6 * BIF_ROW, X1 - rightX, BIF_ROW);
    totals.forEach(([label, value], r) => {
      const bold = r === 6;
      text(label, rightX + 4, bifTop + r * BIF_ROW + 3, 130, 8.5, bold);
      text(value, rightX + 100, bifTop + r * BIF_ROW + 3, X1 - rightX - 106, 8.5, bold, "right");
      if (r > 0) hline(bifTop + r * BIF_ROW, rightX, X1);
    });
    vline(leftEnd, bifTop, bifTop + bifH);
    vline(rightX, bifTop, bifTop + bifH);

    // ---- Terms and signatory ----
    const termsTop = bifTop + bifH;
    hline(termsTop);
    text("Terms And Condition", X0, termsTop + 4, 520, 9, true, "center");
    COMPANY.terms.forEach((t, i) => text(t, X0 + 8, termsTop + 20 + i * 11, 500, 8.5));
    text(`For, ${COMPANY.signatoryName}`, X1 - 260, termsTop + 6, 252, 9, true, "right");
    text("Authorised Signatory", X1 - 260, termsTop + TERMS_H - 16, 252, 8.5, false, "right");

    doc.end();
  });
}
