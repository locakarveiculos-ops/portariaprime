/**
 * Cliente do serviço privado de OCR (ocr-service/server.py). Autenticação entre serviços por token; nunca recebe nem
 * envia credenciais do Supabase ou do Gemini. Prazo propagado (X-Deadline-Ms) e respeitado com AbortSignal.
 * Configuração: OCR_SERVICE_URL (ex.: http://127.0.0.1:8765 em desenvolvimento; ver docs/OCR_ECONOMIA.md para produção)
 * e OCR_SERVICE_TOKEN (segredo). Sem configuração, os modos novos ficam indisponíveis e o fluxo atual segue.
 */
import type { LocalRead } from './label-parse.js';

export class LocalOcrError extends Error {
  constructor(public kind: 'unconfigured' | 'unavailable' | 'busy' | 'timeout' | 'invalid_image' | 'invalid_response', message?: string) {
    super(message || kind);
  }
}

export interface LocalReader {
  read(bytes: Buffer, mime: string, opts: { deadlineMs: number; requestId: string; secondPass?: boolean }): Promise<LocalRead>;
  crop(bytes: Buffer, mime: string, box: [number, number, number, number], opts: { deadlineMs: number }): Promise<Buffer>;
}

const isBox = (b: unknown) => Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === 'number' && v >= -0.01 && v <= 1.01);

/** Valida o formato da resposta antes de usar (serviço comprometido ou versão errada não injeta campos). */
export function validateLocalRead(j: any): LocalRead {
  if (!j || typeof j !== 'object' || !Array.isArray(j.regions) || !Array.isArray(j.barcodes)) throw new LocalOcrError('invalid_response');
  const regions = j.regions.slice(0, 300).filter((r: any) => typeof r?.text === 'string' && typeof r?.score === 'number' && isBox(r?.box))
    .map((r: any) => ({ text: r.text.slice(0, 200), score: Math.max(0, Math.min(1, r.score)), box: r.box,
      ...(r.alt && typeof r.alt.text === 'string' ? { alt: { text: r.alt.text.slice(0, 200), score: Number(r.alt.score) || 0, source: String(r.alt.source || '') } } : {}) }));
  const barcodes = j.barcodes.slice(0, 12).filter((b: any) => typeof b?.text === 'string' && isBox(b?.box))
    .map((b: any) => ({ format: String(b.format || '').slice(0, 30), text: b.text.slice(0, 120), box: b.box }));
  return { version: j.version, regions, barcodes, quality: { warnings: Array.isArray(j.quality?.warnings) ? j.quality.warnings.slice(0, 6) : [] },
    second_pass: j.second_pass, timings_ms: j.timings_ms };
}

/**
 * Credencial do Cloudflare Access (Service Auth) do túnel dedicado do OCR. Só vai para o hostname HTTPS EXATO de
 * OCR_SERVICE_URL (nunca para outro host, nunca em http), e redirecionamentos são recusados para não vazar a credencial.
 * Sem as duas variáveis, nada é enviado (desenvolvimento local em http://127.0.0.1).
 */
export function accessHeaders(target: URL, base: URL, id = process.env.OCR_ACCESS_CLIENT_ID, secret = process.env.OCR_ACCESS_CLIENT_SECRET): Record<string, string> {
  if (!id || !secret) return {};
  if (target.protocol !== 'https:' || base.protocol !== 'https:' || target.host !== base.host) throw new LocalOcrError('unconfigured', 'Access exige o host HTTPS do OCR');
  return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret };
}

export function httpLocalReader(url = process.env.OCR_SERVICE_URL, token = process.env.OCR_SERVICE_TOKEN): LocalReader {
  const call = async (path: string, body: Buffer, headers: Record<string, string>, deadlineMs: number) => {
    if (!url || !token) throw new LocalOcrError('unconfigured');
    let r: Response;
    // Prazo em ms inteiros (AbortSignal.timeout recusa fração: medido no benchmark — toda leitura falhava).
    const ms = Math.max(200, Math.floor(deadlineMs));
    const base = new URL(url), target = new URL(path, base);
    const access = accessHeaders(target, base);
    try {
      r = await fetch(target, { method: 'POST', body: new Uint8Array(body), signal: AbortSignal.timeout(ms), redirect: 'manual',
        headers: { ...access, Authorization: `Bearer ${token}`, 'X-Deadline-Ms': String(Math.max(200, ms - 150)), ...headers } });
    } catch (e: any) {
      throw new LocalOcrError(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'unavailable', String(e?.cause?.code || e?.message || e).slice(0, 120));
    }
    // Redirecionamento (ex.: tela de login do Access) nunca é seguido: credencial não sai do host do OCR.
    if (r.status >= 300 && r.status < 400 || r.type === 'opaqueredirect') throw new LocalOcrError('unavailable', `redirecionamento recusado (HTTP ${r.status})`);
    if (r.status === 401 || r.status === 403) throw new LocalOcrError('unavailable', `credencial recusada (HTTP ${r.status})`);
    if (r.status === 503) throw new LocalOcrError('busy');
    if (r.status === 422 || r.status === 413) throw new LocalOcrError('invalid_image');
    if (!r.ok) throw new LocalOcrError('unavailable', `HTTP ${r.status}`);
    return r;
  };
  return {
    async read(bytes, mime, { deadlineMs, requestId, secondPass = true }) {
      const r = await call('/v1/read', bytes, { 'Content-Type': mime, 'X-Request-Id': requestId.slice(0, 80), 'X-Second-Pass': secondPass ? 'auto' : 'off' }, deadlineMs);
      return validateLocalRead(await r.json().catch(() => null));
    },
    async crop(bytes, mime, box, { deadlineMs }) {
      const r = await call('/v1/crop', bytes, { 'Content-Type': mime, 'X-Crop-Box': box.map((v) => v.toFixed(4)).join(',') }, deadlineMs);
      return Buffer.from(await r.arrayBuffer());
    },
  };
}
