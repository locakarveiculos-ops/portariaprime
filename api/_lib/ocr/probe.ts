/**
 * Sonda interna do caminho Vercel → Cloudflare Access → túnel → OCR (variante B) com uma etiqueta FICTÍCIA de gabarito
 * conhecido. Não toca banco, franquia, Gemini, avisos nem a fila de comparação; não entra nas métricas de precisão.
 * Devolve só números e acertos (sem o texto lido).
 */
import { randomUUID } from 'node:crypto';
import { parseLocalRead } from './label-parse.js';
import { httpLocalReader, LocalOcrError, type LocalReader } from './local-client.js';
import { PROBE_LABEL_JPEG_B64 } from './probe-label.js';

export const PROBE_EXPECTED = { recipient: 'ANAMARTINS', block: '12B', unit: '23', tracking: 'BR7999978035944A' } as const;
const norm = (s: string | null | undefined) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function ocrProbe(reader: LocalReader = httpLocalReader()) {
  const t0 = performance.now();
  try {
    const r = await reader.read(Buffer.from(PROBE_LABEL_JPEG_B64, 'base64'), 'image/jpeg', { deadlineMs: 15_000, requestId: `probe:${randomUUID()}`, secondPass: false });
    const httpMs = Math.round(performance.now() - t0);
    const label = parseLocalRead(r);
    const comp = norm(label.complement);
    return {
      ok: true, synthetic: true, http_ms: httpMs, engine_ms: typeof r.timings_ms?.total === 'number' ? Math.round(r.timings_ms.total) : null,
      version: { service: r.version?.service ?? null, rec: r.version?.rec ?? null, rec_engine: (r.version as any)?.rec_engine ?? null },
      regions: r.regions.length,
      expected: { recipient: norm(label.recipientName) === PROBE_EXPECTED.recipient, destination: comp.includes(PROBE_EXPECTED.block) && comp.includes(PROBE_EXPECTED.unit),
        tracking: label.trackingCode === PROBE_EXPECTED.tracking },
    };
  } catch (e: any) {
    return { ok: false, synthetic: true, http_ms: Math.round(performance.now() - t0), error: e instanceof LocalOcrError ? e.kind : 'unavailable',
      detail: String(e?.message || '').slice(0, 80) };
  }
}
