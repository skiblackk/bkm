import { NextResponse } from 'next/server';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { requirePermission } from '@/lib/auth';
import { WorkAssistantSchema } from '@/lib/ai/schemas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
function safeName(value: string) { return value.normalize('NFKD').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0,60) || 'BKM-Work-Assistant'; }
function pdfBytes(output: ReturnType<typeof WorkAssistantSchema.parse>) {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 52, size: 'A4', bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fillColor('#13264a').fontSize(9).text('BENKIM ASSOCIATES · WORK ASSISTANT', { characterSpacing: 1 });
    doc.moveDown(0.8).fontSize(17).text(output.summary);
    doc.moveDown(0.6).fillColor('#687386').fontSize(8).text(`AI-prepared, pending staff review · ${output.preparedAt ?? new Date().toISOString()}`);
    for (const section of output.sections) { doc.moveDown(1).fillColor('#13264a').fontSize(12).text(section.title); doc.moveDown(0.3).fillColor('#25334a').fontSize(9).text(section.content); }
    if (output.findings.length) { doc.addPage(); doc.fillColor('#13264a').fontSize(15).text('Findings'); for (const item of output.findings) { doc.moveDown(0.7).fillColor(item.severity === 'high' ? '#b42318' : item.severity === 'medium' ? '#9a6700' : '#16784b').fontSize(9).text(`${item.severity.toUpperCase()} · ${item.reference || 'No reference'}`); doc.fillColor('#25334a').fontSize(9).text(item.description); if (item.suggestedAction) doc.fillColor('#687386').text(`Action: ${item.suggestedAction}`); } }
    for (const [title, lines] of [['Missing / needs input', output.missing], ['Next steps', output.nextSteps]] as const) { if (!lines.length) continue; doc.moveDown(1).fillColor('#13264a').fontSize(12).text(title); doc.moveDown(0.3).fillColor('#25334a').fontSize(9).list(lines); }
    if (output.sources.length) { doc.addPage(); doc.fillColor('#13264a').fontSize(14).text('Sources'); for (const source of output.sources) { doc.moveDown(0.7).fillColor('#0f766e').fontSize(9).text(source.title); doc.fillColor('#25334a').text(source.url); if (source.excerpt) doc.fillColor('#687386').text(source.excerpt); doc.text(`Accessed ${source.dateAccessed || 'not recorded'}`); } }
    doc.end();
  });
}

export async function POST(request: Request) {
  try {
    await requirePermission('use_assistant');
    const body = await request.json().catch(() => ({}));
    const parsed = WorkAssistantSchema.safeParse(body.output);
    if (!parsed.success) return NextResponse.json({ error: 'The structured assistant output could not be validated for export.' }, { status: 400 });
    const output = parsed.data;
    const name = safeName(String(body.filename ?? 'BKM-Work-Assistant'));
    if (body.format === 'xlsx') {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Summary'], [output.summary], ['Prepared at'], [output.preparedAt ?? ''], [], ['Section','Content'], ...output.sections.map((row) => [row.title,row.content])]), 'Summary');
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(output.findings.map((row) => ({ Severity: row.severity, Finding: row.description, Reference: row.reference, SuggestedAction: row.suggestedAction }))), 'Findings');
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(output.sources.map((row) => ({ Title: row.title, URL: row.url, DateAccessed: row.dateAccessed, Excerpt: row.excerpt }))), 'Sources');
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Missing / needs input'], ...output.missing.map((line) => [line]), [], ['Next steps'], ...output.nextSteps.map((line) => [line])]), 'Follow-up');
      const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      return new NextResponse(new Uint8Array(buffer), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"`, 'Cache-Control': 'no-store' } });
    }
    if (body.format !== 'pdf') return NextResponse.json({ error: 'Choose PDF or Excel export.' }, { status: 400 });
    const buffer = await pdfBytes(output);
    return new NextResponse(new Uint8Array(buffer), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"`, 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The assistant result could not be exported.';
    return NextResponse.json({ error: message }, { status: /permission/i.test(message) ? 403 : 500 });
  }
}
