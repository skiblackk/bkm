import AdmZip from 'adm-zip';
import type { Grid } from './document-parser';

const API_ROOT = 'https://pdf-services.adobe.io';

type AdobeElement = { Path?: string; Text?: string; Bounds?: number[] };
type StructuredData = { elements?: AdobeElement[] };
type AdobeJobStatus = { status?: string; resource?: { assetID?: string }; asset?: { assetID?: string } };

function makeGrid(elements: AdobeElement[]): Grid {
  const tableCells = new Map<string, Map<number, string>>();
  for (const element of elements) {
    const path = element.Path ?? '';
    const row = path.match(/\/TR(?:\[(\d+)\])?(?:\/|$)/i);
    const cell = path.match(/\/(?:TD|TH)(?:\[(\d+)\])?(?:\/|$)/i);
    if (!row || !cell || !/\/Table(?:\[\d+\])?(?:\/|$)/i.test(path)) continue;
    // Adobe omits the index for the first row/cell and numbers later ones from 2.
    const rowIndex = row[1] ? Number(row[1]) : 1;
    const cellIndex = cell[1] ? Number(cell[1]) : 1;
    const cells = tableCells.get(String(rowIndex)) ?? new Map<number, string>();
    const current = cells.get(cellIndex) ?? '';
    cells.set(cellIndex, [current, element.Text ?? ''].filter(Boolean).join(' '));
    tableCells.set(String(rowIndex), cells);
  }
  if (tableCells.size) {
    const rows = Array.from(tableCells.entries())
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, cells]) => {
        const max = Math.max(...Array.from(cells.keys()));
        return Array.from({ length: max }, (_, index) => cells.get(index + 1) ?? '');
      })
      .filter((row) => row.some((value) => value.trim()));
    const width = Math.max(...rows.map((row) => row.length));
    const blankColumns = Array.from({ length: width }, (_, col) => col).filter((col) => rows.every((row) => !(row[col] ?? '').trim()));
    return rows.map((row) => row.filter((_value, col) => !blankColumns.includes(col)));
  }
  const lines = elements.map((element) => element.Text?.trim() ?? '').filter(Boolean);
  return lines.map((line) => [line]);
}

async function responseError(response: Response, fallback: string) {
  const body = await response.text().catch(() => '');
  return new Error(`${fallback}${body ? ` (${body.slice(0, 400)})` : ` (HTTP ${response.status})`}`);
}

/** Extracts a PDF through Adobe PDF Services. Credentials are server-only. */
export async function extractPdfWithAdobe(bytes: Buffer): Promise<{ text: string; grid: Grid }> {
  const clientId = process.env.ADOBE_CLIENT_ID?.trim();
  const clientSecret = process.env.ADOBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) throw new Error('Adobe PDF Services is not configured.');

  const tokenResponse = await fetch(`${API_ROOT}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(15000),
  });
  if (!tokenResponse.ok) throw await responseError(tokenResponse, 'Adobe authentication failed');
  const tokenData = await tokenResponse.json() as { access_token?: string };
  if (!tokenData.access_token) throw new Error('Adobe did not return an access token.');
  const headers = { Authorization: `Bearer ${tokenData.access_token}`, 'x-api-key': clientId };

  const assetResponse = await fetch(`${API_ROOT}/assets`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaType: 'application/pdf' }),
    signal: AbortSignal.timeout(15000),
  });
  if (!assetResponse.ok) throw await responseError(assetResponse, 'Adobe could not prepare the PDF upload');
  const asset = await assetResponse.json() as { assetID?: string; uploadUri?: string };
  if (!asset.assetID || !asset.uploadUri) throw new Error('Adobe returned incomplete upload details.');

  const uploadResponse = await fetch(asset.uploadUri, {
    method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(45000),
  });
  if (!uploadResponse.ok) throw await responseError(uploadResponse, 'Adobe could not receive the PDF');

  const jobResponse = await fetch(`${API_ROOT}/operation/extractpdf`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetID: asset.assetID, elementsToExtract: ['text', 'tables'], tableOutputFormat: 'xlsx' }),
    signal: AbortSignal.timeout(20000),
  });
  if (jobResponse.status !== 201 && !jobResponse.ok) throw await responseError(jobResponse, 'Adobe could not start PDF extraction');
  const statusUrl = jobResponse.headers.get('location');
  if (!statusUrl) throw new Error('Adobe did not return an extraction job location.');

  let result: AdobeJobStatus = {};
  for (let attempt = 0; attempt < 18; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1200));
    const statusResponse = await fetch(statusUrl, { headers, signal: AbortSignal.timeout(12000) });
    if (!statusResponse.ok) throw await responseError(statusResponse, 'Adobe extraction status check failed');
    result = await statusResponse.json() as typeof result;
    if (result?.status?.toLowerCase() === 'done') break;
    if (result?.status?.toLowerCase() === 'failed') throw new Error('Adobe could not extract this PDF.');
  }
  if (result?.status?.toLowerCase() !== 'done') throw new Error('Adobe PDF extraction took too long. Please try again.');

  const resultAssetId = result.resource?.assetID ?? result.asset?.assetID;
  if (!resultAssetId) throw new Error('Adobe completed extraction but did not return its result asset.');
  const downloadResponse = await fetch(`${API_ROOT}/assets/${encodeURIComponent(resultAssetId)}`, { headers, signal: AbortSignal.timeout(15000) });
  if (!downloadResponse.ok) throw await responseError(downloadResponse, 'Adobe could not provide the extracted results');
  const download = await downloadResponse.json() as { downloadUri?: string };
  if (!download.downloadUri) throw new Error('Adobe did not return a results download link.');
  const zipResponse = await fetch(download.downloadUri, { signal: AbortSignal.timeout(30000) });
  if (!zipResponse.ok) throw await responseError(zipResponse, 'Adobe results could not be downloaded');
  const zip = new AdmZip(Buffer.from(await zipResponse.arrayBuffer()));
  const jsonEntry = zip.getEntry('structuredData.json');
  if (!jsonEntry) throw new Error('Adobe results did not include structured PDF data.');
  const structured = JSON.parse(jsonEntry.getData().toString('utf8')) as StructuredData;
  const elements = structured.elements ?? [];
  const text = elements.map((element) => element.Text?.trim() ?? '').filter(Boolean).join('\n');
  if (!text) throw new Error('Adobe did not find readable text in this PDF.');
  return { text: text.slice(0, 200000), grid: makeGrid(elements).slice(0, 4000) };
}
