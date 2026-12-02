/**
 * Client-facing invoice document.
 *
 * Deliberately a sibling of quotation-pdf.ts rather than a variant of it. A
 * quotation asks for a decision, so it carries "valid until" and a signature
 * strip. An invoice asks for money, so it must carry a due date, what has been
 * paid, what is still outstanding, and how to pay. Reusing the quotation
 * renderer with a different title would have printed a document that says
 * QUOTATION and has nowhere to say when the money is due.
 *
 * The grid is copied from the quotation so the two documents read as one
 * stationery system: same header band, same column geometry, same type ramp.
 */

import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as path from 'node:path';

export type InvoiceLine = {
  description: string;
  quantity: number;
  unitPrice: number;
  discountPct: number;
  taxRate: number;
  lineSubtotal: number;
  lineDiscount: number;
  lineTax: number;
  lineTotal: number;
};

export type InvoiceDocumentInput = {
  issuer: {
    name: string;
    tagline: string;
    addressLines: string[];
    email: string;
    phone: string;
    website: string;
    pin?: string;
  };
  invoice: {
    number: string;
    status: string;
    issueDate: string;
    dueDate: string;
    currency: string;
    service: string;
    description: string;
    subtotal: number;
    discountTotal: number;
    taxLabel: string;
    taxRate: number;
    taxTotal: number;
    total: number;
    amountPaid: number;
    balance: number;
    paymentTerms: string;
    notes: string;
    quotationNumber: string;
    preparedBy: string;
  };
  client: {
    company: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
  };
  /** Printed under "How to pay". Omitted entirely when empty. */
  remittance?: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    branch: string;
    swift: string;
    reference: string;
  } | null;
  lines: InvoiceLine[];
};

const NAVY = '#14233b';
const INK = '#1d2739';
const MUTED = '#6b7280';
const FAINT = '#9aa1ad';
const GOLD = '#c89a42';
const LINE = '#e3e1da';
const CANVAS = '#f7f5f0';
const PAID = '#1f7a53';
const DUE = '#a8431f';

const naira = (value: number) => new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
const money = (currency: string, value: number) => `${currency} ${naira(value)}`;
const safe = (value: unknown) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();

function logoBuffer(): Buffer | null {
  try {
    return readFileSync(join(process.cwd(), 'public', 'brand', 'bkm-logo.png'));
  } catch {
    return null;
  }
}

type Ctx = PDFKit.PDFDocument;

const FONT_DIR = path.join(process.cwd(), 'assets', 'fonts');
const FONTS = {
  regular: path.join(FONT_DIR, 'Inter-400.ttf'),
  medium: path.join(FONT_DIR, 'Inter-500.ttf'),
  semibold: path.join(FONT_DIR, 'Inter-600.ttf'),
  bold: path.join(FONT_DIR, 'Inter-700.ttf'),
} as const;

type Weight = keyof typeof FONTS;

function registerFonts(doc: PDFKit.PDFDocument) {
  for (const [weight, file] of Object.entries(FONTS) as [Weight, string][]) {
    doc.registerFont(`Brand-${weight}`, file);
  }
}

function font(doc: PDFKit.PDFDocument, weight: Weight = 'regular', size?: number) {
  doc.font(`Brand-${weight}`);
  if (size) doc.fontSize(size);
  return doc;
}

function rule(doc: Ctx, y: number, colour = LINE, x = 48, width = 499) {
  doc.save().moveTo(x, y).lineTo(x + width, y).lineWidth(0.7).strokeColor(colour).stroke().restore();
}

function label(doc: Ctx, text: string, x: number, y: number, colour = FAINT) {
  font(doc, 'bold').fontSize(6.6).fillColor(colour).text(text.toUpperCase(), x, y, { characterSpacing: 0.9 });
}

/** The status pill that sits under the invoice number in the header. */
function statusChip(doc: Ctx, status: string, right: number, y: number) {
  const settled = /paid/i.test(status) && !/part/i.test(status);
  const overdue = /overdue/i.test(status);
  const bg = settled ? '#1f7a53' : overdue ? '#a8431f' : '#8a6d2f';

  font(doc, 'bold').fontSize(6.2);
  const text = status.toUpperCase();
  const width = doc.widthOfString(text, { characterSpacing: 0.8 }) + 14;
  const x = right - width;
  doc.save().roundedRect(x, y - 2.5, width, 13, 6.5).fill(bg).restore();
  font(doc, 'bold').fontSize(6.2).fillColor('#ffffff')
    .text(text, x, y + 0.8, { width, align: 'center', characterSpacing: 0.8, lineBreak: false });
}

function header(doc: Ctx, input: InvoiceDocumentInput) {
  const inv = input.invoice;
  doc.rect(0, 0, 595.28, 132).fill(NAVY);
  doc.rect(0, 132, 595.28, 2.4).fill(GOLD);

  const logo = logoBuffer();
  if (logo) {
    doc.save().roundedRect(48, 34, 116, 46, 3).fill('#ffffff').restore();
    doc.image(logo, 52, 38, { fit: [108, 38] });
  } else {
    font(doc, 'bold').fontSize(17).fillColor('#ffffff').text(input.issuer.name.toUpperCase(), 48, 42, { lineBreak: false });
  }

  font(doc, 'regular').fontSize(7.4).fillColor('#9fb0c6')
    .text(input.issuer.tagline, 48, 88, { width: 260, lineBreak: false });

  const right = 547.28;
  font(doc, 'bold').fontSize(27).fillColor('#ffffff')
    .text('INVOICE', 300, 34, { width: 247.28, align: 'right', characterSpacing: -0.6 });
  font(doc, 'regular').fontSize(9.5).fillColor(GOLD)
    .text(inv.number, 300, 68, { width: 247.28, align: 'right', lineBreak: false });
  statusChip(doc, inv.status, right, 82);

  // Issued / Due, the two dates a client checks first.
  label(doc, 'Issued', right - 178, 96, '#7e90a8');
  font(doc, 'bold').fontSize(8.2).fillColor('#ffffff').text(inv.issueDate, right - 178, 106, { width: 80, align: 'right', lineBreak: false });
  label(doc, 'Due', right - 94, 96, '#7e90a8');
  font(doc, 'bold').fontSize(8.2).fillColor('#ffffff').text(inv.dueDate, right - 94, 106, { width: 80, align: 'right', lineBreak: false });
}

/** Issuer on the left, the party being billed on the right. */
function parties(doc: Ctx, input: InvoiceDocumentInput) {
  const top = 156;
  label(doc, 'From', 48, top, GOLD);
  font(doc, 'bold').fontSize(10.5).fillColor(NAVY).text(input.issuer.name, 48, top + 12, { width: 220 });
  font(doc, 'regular').fontSize(7.8).fillColor(MUTED)
    .text(input.issuer.addressLines.join('\n'), 48, top + 27, { width: 220, lineGap: 1.6 });
  const issuerExtra = [input.issuer.email, input.issuer.phone].filter(Boolean).join('  ·  ');
  font(doc, 'regular').fontSize(7.8).fillColor(MUTED).text(issuerExtra, 48, doc.y + 2, { width: 220 });
  if (input.issuer.pin) font(doc, 'regular').fontSize(7.8).fillColor(MUTED).text(`PIN ${input.issuer.pin}`, 48, doc.y + 1, { width: 220 });

  label(doc, 'Billed to', 300, top, GOLD);
  font(doc, 'bold').fontSize(10.5).fillColor(NAVY).text(input.client.company, 300, top + 12, { width: 247 });
  const contactLines = [
    input.client.contactName,
    input.client.contactEmail,
    input.client.contactPhone,
  ].filter((line) => Boolean(line && String(line).trim()));
  font(doc, 'regular').fontSize(7.8).fillColor(MUTED)
    .text(contactLines.join('\n'), 300, top + 27, { width: 247, lineGap: 1.6 });
}

/** What is being billed, and which quotation authorised it. */
function subject(doc: Ctx, input: InvoiceDocumentInput) {
  const y = 246;
  doc.save().roundedRect(48, y, 499, 52, 3).fill(CANVAS).restore();
  doc.rect(48, y, 3, 52).fill(GOLD);
  label(doc, 'Invoice for', 60, y + 9, FAINT);
  font(doc, 'bold').fontSize(10).fillColor(NAVY).text(safe(input.invoice.service), 60, y + 19, { width: 400 });
  const meta = safe(input.invoice.description);
  if (meta) {
    font(doc, 'regular').fontSize(7.6).fillColor(MUTED).text(meta, 60, y + 32, { width: 400, height: 14, ellipsis: true });
  }
  if (input.invoice.quotationNumber) {
    font(doc, 'regular').fontSize(7.2).fillColor(FAINT)
      .text(`Ref ${input.invoice.quotationNumber}`, 448, y + 22, { width: 87, align: 'right', lineBreak: false });
  }
}

const COLS = {
  description: { x: 54, w: 204 },
  quantity: { x: 262, w: 34 },
  unit: { x: 300, w: 78 },
  discount: { x: 382, w: 58 },
  tax: { x: 444, w: 36 },
  total: { x: 484, w: 57 },
};

function tableHead(doc: Ctx, y: number) {
  doc.save().rect(48, y, 499, 20).fill(NAVY).restore();
  const t = y + 6.6;
  font(doc, 'bold').fontSize(6.4).fillColor('#ffffff');
  doc.text('DESCRIPTION', COLS.description.x, t, { width: COLS.description.w, lineBreak: false });
  doc.text('QTY', COLS.quantity.x, t, { width: COLS.quantity.w, align: 'right', lineBreak: false });
  doc.text('UNIT PRICE', COLS.unit.x, t, { width: COLS.unit.w, align: 'right', lineBreak: false });
  doc.text('DISCOUNT', COLS.discount.x, t, { width: COLS.discount.w, align: 'right', lineBreak: false });
  doc.text('TAX', COLS.tax.x, t, { width: COLS.tax.w, align: 'right', lineBreak: false });
  doc.text('AMOUNT', COLS.total.x, t, { width: COLS.total.w, align: 'right', lineBreak: false });
  return y + 20;
}

/**
 * A quotation built from the header alone produces an invoice with no copied
 * line items — every quotation in the system today is in that state. Rather
 * than print an empty table, show the one line the invoice actually asserts:
 * the net amount carried over from the accepted quotation.
 */
function summaryLine(input: InvoiceDocumentInput): InvoiceLine[] {
  const inv = input.invoice;
  return [{
    // Kept short: the quotation number already sits in the strip above as
    // "Ref", and a longer string wraps into the row rule below it.
    description: 'Amount due per accepted quotation',
    quantity: 1,
    unitPrice: inv.subtotal,
    discountPct: 0,
    taxRate: inv.taxRate,
    lineSubtotal: inv.subtotal,
    lineDiscount: 0,
    lineTax: inv.taxTotal,
    lineTotal: inv.subtotal + inv.taxTotal,
  }];
}

function tableRows(doc: Ctx, input: InvoiceDocumentInput, startY: number) {
  let y = startY;
  const lines = input.lines.length ? input.lines : summaryLine(input);
  lines.forEach((line, index) => {
    const rows = Math.max(1, Math.ceil(String(line.description).length / 40));
    const height = Math.max(24, 11 + rows * 9);
    if (y + height > 660) {
      doc.addPage();
      y = tableHead(doc, 48);
    }
    if (index % 2 === 1) doc.save().rect(48, y, 499, height).fill('#fbfaf7').restore();
    const ty = y + 8;
    font(doc, 'bold').fontSize(8.2).fillColor(INK)
      .text(safe(line.description), COLS.description.x, ty, { width: COLS.description.w, lineGap: 1 });
    font(doc, 'regular').fontSize(8).fillColor(MUTED);
    doc.text(String(line.quantity), COLS.quantity.x, ty, { width: COLS.quantity.w, align: 'right', lineBreak: false });
    doc.text(naira(line.unitPrice), COLS.unit.x, ty, { width: COLS.unit.w, align: 'right', lineBreak: false });
    doc.text(line.discountPct > 0 ? `${line.discountPct}%` : '—', COLS.discount.x, ty, { width: COLS.discount.w, align: 'right', lineBreak: false });
    doc.text(line.taxRate > 0 ? `${line.taxRate}%` : '—', COLS.tax.x, ty, { width: COLS.tax.w, align: 'right', lineBreak: false });
    font(doc, 'bold').fontSize(8.2).fillColor(INK)
      .text(naira(line.lineTotal), COLS.total.x, ty, { width: COLS.total.w, align: 'right', lineBreak: false });
    rule(doc, y + height, '#eceae4');
    y += height;
  });
  return y;
}

function totals(doc: Ctx, input: InvoiceDocumentInput, y: number) {
  const inv = input.invoice;
  const left = 296;
  const width = 251;
  const labelWidth = 96;
  const row = (name: string, amount: string, opts: { bold?: boolean; colour?: string; ink?: string } = {}) => {
    font(doc, opts.bold ? 'bold' : 'regular').fontSize(opts.bold ? 9.4 : 8.4).fillColor(opts.colour ?? MUTED)
      .text(name, left, y, { width: labelWidth, lineBreak: false });
    font(doc, opts.bold ? 'bold' : 'regular').fontSize(opts.bold ? 9.4 : 8.4).fillColor(opts.ink ?? opts.colour ?? INK)
      .text(amount, left + labelWidth, y, { width: width - labelWidth, align: 'right', lineBreak: false });
    y += opts.bold ? 18 : 14;
  };

  y += 6;
  row('Subtotal', money(inv.currency, inv.subtotal));
  if (inv.discountTotal > 0) row('Discount', `(${money(inv.currency, inv.discountTotal)})`);
  // An untaxed invoice prints no tax line at all; "VAT KES 0.00" is noise on
  // a client document and reads like an error.
  if (inv.taxTotal > 0) row(`${inv.taxLabel}${inv.taxRate ? ` (${inv.taxRate}%)` : ''}`, money(inv.currency, inv.taxTotal));
  row('Invoice total', money(inv.currency, inv.total), { bold: true, colour: NAVY, ink: NAVY });

  if (inv.amountPaid > 0) {
    row('Paid to date', `(${money(inv.currency, inv.amountPaid)})`, { colour: PAID, ink: PAID });
  }

  // The amount actually owed gets the band — it is the one figure a client
  // should be able to find without reading anything else. A fully paid invoice
  // says so rather than printing a zero balance in the same alarm colours.
  const settled = inv.balance <= 0;
  doc.save().roundedRect(left - 10, y + 2, width + 10, 34, 2).fill(settled ? PAID : NAVY).restore();
  const inset = 10;
  font(doc, 'bold').fontSize(7.6).fillColor('#d6e6e0')
    .text(settled ? 'PAID IN FULL' : 'BALANCE DUE', left, y + 12, { width: 120, characterSpacing: 1.1, lineBreak: false });
  // "Nothing outstanding" is longer than any amount string, so the settled
  // state drops a size or two to stay on one line inside the band.
  font(doc, 'bold').fontSize(settled ? 10.5 : 12.5).fillColor('#ffffff')
    .text(settled ? 'Nothing outstanding' : money(inv.currency, inv.balance), left + 120, y + (settled ? 10 : 8), { width: width - 120 - inset, align: 'right', lineBreak: false });
  return y + 46;
}

function blocks(doc: Ctx, input: InvoiceDocumentInput, y: number) {
  const inv = input.invoice;
  const sections: Array<[string, string]> = [
    ['Payment terms', inv.paymentTerms],
    ['Notes', inv.notes],
  ];

  if (input.remittance) {
    const r = input.remittance;
    const lines = [
      r.bankName && `Bank: ${r.bankName}`,
      r.accountName && `Account name: ${r.accountName}`,
      r.accountNumber && `Account number: ${r.accountNumber}`,
      r.branch && `Branch: ${r.branch}`,
      r.swift && `SWIFT: ${r.swift}`,
      r.reference && `Payment reference: ${r.reference}`,
    ].filter(Boolean) as string[];
    if (lines.length) sections.push(['How to pay', lines.join('\n')]);
  }

  sections.forEach(([title, body]) => {
    if (!body) return;
    if (y > 690) { doc.addPage(); y = 48; }
    label(doc, title, 48, y, GOLD);
    font(doc, 'regular').fontSize(7.8).fillColor('#4b5563')
      .text(safe(body), 48, y + 11, { width: 499, lineGap: 2.6 });
    y = doc.y + 14;
  });

  return y;
}

function footer(doc: Ctx, input: InvoiceDocumentInput) {
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(pages.start + i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = 794;
    rule(doc, y, LINE);
    font(doc, 'regular').fontSize(6.6).fillColor(FAINT)
      .text(`${input.issuer.name}  ·  ${input.issuer.website}  ·  ${input.issuer.email}`, 48, y + 7, { width: 360, lineBreak: false });
    font(doc, 'regular').fontSize(6.6).fillColor(FAINT)
      .text(`${input.invoice.number}  ·  Page ${i + 1} of ${pages.count}`, 388, y + 7, { width: 159, align: 'right', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
}

export function renderInvoicePdf(input: InvoiceDocumentInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 48,
        bufferPages: true,
        font: FONTS.regular,
        info: {
          Title: `Invoice ${input.invoice.number}`,
          Author: input.issuer.name,
          Subject: `${input.invoice.service} — billed to ${input.client.company}`,
          Keywords: `invoice, ${input.invoice.number}, ${input.client.company}`,
          Creator: 'BKM Operations Hub',
        },
      });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      registerFonts(doc);

      header(doc, input);
      parties(doc, input);
      subject(doc, input);
      let y = tableHead(doc, 312);
      y = tableRows(doc, input, y);
      y = totals(doc, input, y);
      blocks(doc, input, y + 8);
      footer(doc, input);

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
