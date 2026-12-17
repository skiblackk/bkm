import { BorderStyle, Document, Footer, Header, HeadingLevel, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import PDFDocument from 'pdfkit';
import path from 'node:path';

const NAVY = '17324D';
const TEAL = '0F766E';
const GOLD = 'B58A3A';
const FONT = 'Inter';

function titleFromText(text: string) {
  const first = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? 'BKM Client Proposal';
  return first.replace(/^#+\s*/, '').slice(0, 100);
}

function isHeading(line: string) {
  const clean = line.replace(/^#{1,6}\s*/, '').trim();
  return clean.length > 2 && clean.length < 100 && (
    /^\d+(?:\.\d+)*\s+[A-Z]/.test(clean)
    || clean === clean.toLocaleUpperCase() && /[A-Z]/.test(clean)
    || /^(proposal at a glance|quotation|cost proposal|scope of services|our understanding|expected outputs|deliverables|proposed team|firm profile|conclusion|payment terms|assumptions|acceptance|details needed before issue)$/i.test(clean)
  );
}

function stripInlineMarkdown(text: string) {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function parseTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => stripInlineMarkdown(cell.trim()));
}

function markdownTable(lines: string[]): Table | null {
  const rows = lines
    .filter((line) => !/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line))
    .map(parseTableRow);
  if (rows.length < 2) return null;
  const columnCount = Math.max(2, ...rows.map((row) => row.length));
  const widths = Array.from({ length: columnCount }, () => Math.floor(9700 / columnCount));
  if (widths.length) widths[widths.length - 1] += 9700 - widths.reduce((sum, value) => sum + value, 0);
  const tableRows = rows.map((row, rowIndex) => new TableRow({
    children: Array.from({ length: columnCount }, (_, columnIndex) => {
      const header = rowIndex === 0;
      const content = row[columnIndex] ?? '';
      return new TableCell({
        width: { size: widths[columnIndex], type: WidthType.DXA },
        margins: { top: 90, bottom: 90, left: 100, right: 100 },
        shading: { fill: header ? TEAL : rowIndex % 2 ? 'F1F5F8' : 'FFFFFF', type: ShadingType.CLEAR },
        children: [new Paragraph({
          children: [new TextRun({ text: content, font: FONT, size: 18, bold: header, color: header ? 'FFFFFF' : '263746' })],
          spacing: { after: 0 },
        })],
      });
    }),
  }));
  return new Table({
    rows: tableRows,
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: widths,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'D7E0E5' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D7E0E5' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 3, color: 'D7E0E5' },
      insideVertical: { style: BorderStyle.SINGLE, size: 3, color: 'D7E0E5' },
    },
  });
}

function toWordParagraphs(text: string): Array<Paragraph | Table> {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const title = titleFromText(text);
  let hasTitle = false;
  const blocks: Array<Paragraph | Table> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) { blocks.push(new Paragraph({ text: '' })); continue; }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      const tableLines: string[] = [];
      let cursor = i;
      while (cursor < lines.length && /^\s*\|.*\|\s*$/.test(lines[cursor].trim())) {
        tableLines.push(lines[cursor].trim());
        cursor += 1;
      }
      const table = markdownTable(tableLines);
      if (table) blocks.push(table);
      i = cursor - 1;
      continue;
    }

    const clean = line.replace(/^#{1,6}\s*/, '');
    if (!hasTitle) {
      blocks.push(new Paragraph({
        text: stripInlineMarkdown(clean),
        heading: HeadingLevel.TITLE,
        spacing: { before: 0, after: 240 },
        thematicBreak: true,
      }));
      hasTitle = true;
      continue;
    }
    if (isHeading(clean)) {
      blocks.push(new Paragraph({
        text: stripInlineMarkdown(clean),
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 280, after: 110 },
        keepNext: true,
      }));
      continue;
    }
    const bullet = clean.match(/^[-•]\s+(.+)$/);
    if (bullet) {
      blocks.push(new Paragraph({ text: stripInlineMarkdown(bullet[1]), bullet: { level: 0 }, spacing: { after: 80 } }));
      continue;
    }
    const numbered = clean.match(/^(\d+)[.)]\s+(.+)$/);
    if (numbered) {
      blocks.push(new Paragraph({ text: `${numbered[1]}. ${stripInlineMarkdown(numbered[2])}`, spacing: { after: 90 } }));
      continue;
    }
    blocks.push(new Paragraph({
      children: [new TextRun({ text: stripInlineMarkdown(clean), font: FONT, size: 21, color: '263746' })],
      spacing: { after: 130, line: 310 },
      alignment: 'both',
    }));
  }
  if (!hasTitle) blocks.unshift(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  return blocks;
}

export async function makeProposalWord(text: string): Promise<Buffer> {
  const doc = new Document({
    creator: 'BKM Associates',
    title: titleFromText(text),
    description: 'Editable BKM proposal or quotation draft for staff review',
    styles: {
      default: {
        document: { run: { font: FONT, size: 21, color: '263746' }, paragraph: { spacing: { after: 120, line: 300 } } },
        title: { run: { font: FONT, size: 38, bold: true, color: NAVY }, paragraph: { spacing: { before: 0, after: 240 } } },
        heading1: { run: { font: FONT, size: 27, bold: true, color: TEAL }, paragraph: { spacing: { before: 260, after: 100 } } },
      },
    },
    sections: [{
      properties: { page: { margin: { top: 1100, right: 1100, bottom: 1050, left: 1100 } } },
      headers: { default: new Header({ children: [new Paragraph({ children: [new TextRun({ text: 'BKM  |  BENKIM ASSOCIATES', font: FONT, bold: true, size: 16, color: TEAL })], border: { bottom: { color: GOLD, size: 8, space: 6, style: 'single' } } })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ children: [new TextRun({ text: 'CONFIDENTIAL DRAFT — for staff review and editing', font: FONT, size: 16, color: '667085' })], alignment: 'center' })] }) },
      children: toWordParagraphs(text),
    }],
  });
  return Packer.toBuffer(doc);
}

function pdfFont(doc: PDFKit.PDFDocument, weight: 'regular' | 'medium' | 'bold') {
  const filename = weight === 'bold' ? 'Inter-700.ttf' : weight === 'medium' ? 'Inter-500.ttf' : 'Inter-400.ttf';
  const asset = path.join(process.cwd(), 'assets', 'fonts', filename);
  try { doc.font(asset); } catch { doc.font(weight === 'bold' ? 'Helvetica-Bold' : 'Helvetica'); }
}

export async function makeApprovedPdf(docxBuffer: Buffer): Promise<Buffer> {
  // Preserve the edited Word content, then apply BKM's clean, branded PDF layout.
  const mammoth = await import('mammoth');
  const extracted = await mammoth.extractRawText({ buffer: docxBuffer });
  const lines = extracted.value.replace(/\r\n/g, '\n').split('\n');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 58, info: { Title: titleFromText(extracted.value), Author: 'BKM Associates', Subject: 'Approved client proposal or quotation' }, font: path.join(process.cwd(), 'assets', 'fonts', 'Inter-400.ttf') });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    pdfFont(doc, 'bold');
    doc.fillColor(TEAL).fontSize(10).text('BKM  |  BENKIM ASSOCIATES', { characterSpacing: 1.2 });
    doc.moveDown(0.5).strokeColor(GOLD).lineWidth(1.5).moveTo(58, doc.y).lineTo(537, doc.y).stroke();
    doc.moveDown(1.2);
    let firstContent = true;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) { doc.moveDown(0.45); continue; }
      if (firstContent) {
        pdfFont(doc, 'bold'); doc.fillColor(NAVY).fontSize(20).text(line, { align: 'left' });
        doc.moveDown(0.5); firstContent = false; continue;
      }
      if (isHeading(line)) {
        doc.moveDown(0.45); pdfFont(doc, 'bold'); doc.fillColor(TEAL).fontSize(12).text(line, { paragraphGap: 3 }); doc.moveDown(0.15);
      } else {
        pdfFont(doc, 'regular'); doc.fillColor('263746').fontSize(9.5).text(line.replace(/^[-•]\s*/, '• '), { align: 'left', lineGap: 3 });
      }
    }
    doc.moveDown(1).strokeColor(GOLD).lineWidth(0.8).moveTo(58, doc.page.height - 48).lineTo(537, doc.page.height - 48).stroke();
    pdfFont(doc, 'medium'); doc.fillColor('667085').fontSize(8).text('BKM Associates  |  Approved draft', 58, doc.page.height - 38, { align: 'center', width: 479 });
    doc.end();
  });
}
