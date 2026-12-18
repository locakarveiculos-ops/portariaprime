/**
 * Foto na retirada: armazenamento privado no Cloudflare R2 (API S3, assinatura SigV4 feita aqui, sem SDK) e saneamento
 * do JPEG recebido. O navegador nunca recebe chave, caminho, URL do R2 ou link assinado: upload e leitura passam pela API.
 * Sem as variáveis R2_PICKUP_* a função fica indisponível (a retirada convencional segue normal).
 */
import { createHash, createHmac } from 'node:crypto';

export const PHOTO_MAX_BYTES = 1024 * 1024;
const MIN_BYTES = 2048;           // abaixo disso não é um quadro útil (vazio ou corrompido)
const MAX_SIDE = 1280;            // cliente envia até 960 px; margem para aparelhos que arredondam
const MAX_PIXELS = 1280 * 1280;

export interface ObjectStore {
  put(key: string, body: Uint8Array, sha256: string): Promise<void>;
  head(key: string): Promise<{ size: number } | null>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

export const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();

/** Assinatura AWS SigV4 (cabeçalho Authorization). Exportada para teste com o vetor oficial da AWS. */
export function sigV4(o: { method: string; url: URL; headers: Record<string, string>; payloadHash: string; accessKey: string; secret: string;
  region: string; service: string; amzDate: string }) {
  const date = o.amzDate.slice(0, 8);
  const h = Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const names = Object.keys(h).sort();
  const query = [...o.url.searchParams.entries()].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = o.url.pathname.split('/').map((p) => encodeURIComponent(decodeURIComponent(p))).join('/') || '/';
  const canonical = [o.method, path, query, names.map((n) => `${n}:${h[n]}\n`).join(''), names.join(';'), o.payloadHash].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', o.amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, date), o.region), o.service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${o.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

/** Configuração só do servidor; host nunca vem do cliente. */
export function r2Config(env: Record<string, string | undefined> = process.env) {
  const account = env.R2_PICKUP_ACCOUNT_ID, bucket = env.R2_PICKUP_BUCKET, key = env.R2_PICKUP_ACCESS_KEY_ID, secret = env.R2_PICKUP_SECRET_ACCESS_KEY;
  if (!account || !bucket || !key || !secret) return null;
  if (!/^[a-f0-9]{32}$/.test(account) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) return null;
  const endpoint = (env.R2_PICKUP_ENDPOINT || `https://${account}.r2.cloudflarestorage.com`).replace(/\/$/, '');
  if (!/^https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com$/.test(endpoint)) return null;   // inclui endpoints de jurisdição (ex.: .eu.)
  return { endpoint, bucket, key, secret };
}

export const emergencyStop = (env: Record<string, string | undefined> = process.env) => env.PICKUP_PHOTO_EMERGENCY_STOP === 'true';

export function r2Store(cfg: NonNullable<ReturnType<typeof r2Config>>, fetcher: typeof fetch = fetch): ObjectStore {
  const call = async (method: string, objKey: string, body?: Uint8Array, payloadHash = sha256('')) => {
    if (!/^t\/[0-9a-f-]{36}\/[0-9a-f]{32}\.jpg$/.test(objKey)) throw new Error('chave inválida');
    const url = new URL(`${cfg.endpoint}/${cfg.bucket}/${objKey}`);
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
    if (body) headers['content-type'] = 'image/jpeg';
    const authorization = sigV4({ method, url, headers, payloadHash, accessKey: cfg.key, secret: cfg.secret, region: 'auto', service: 's3', amzDate });
    const { host: _host, ...send } = headers;
    return fetcher(url, { method, headers: { ...send, authorization }, body: body as any, signal: AbortSignal.timeout(15_000), redirect: 'error' });
  };
  return {
    // O R2 confere o corpo contra x-amz-content-sha256: bytes diferentes do hash são recusados na gravação.
    async put(k, body, hash) { const r = await call('PUT', k, body, hash); if (!r.ok) throw new Error(`R2 PUT ${r.status}`); },
    async head(k) { const r = await call('HEAD', k); if (r.status === 404) return null; if (!r.ok) throw new Error(`R2 HEAD ${r.status}`);
      return { size: Number(r.headers.get('content-length') || 0) }; },
    async get(k) { const r = await call('GET', k); if (r.status === 404) return null; if (!r.ok) throw new Error(`R2 GET ${r.status}`);
      return new Uint8Array(await r.arrayBuffer()); },
    async delete(k) { const r = await call('DELETE', k); if (!r.ok && r.status !== 404) throw new Error(`R2 DELETE ${r.status}`); },
  };
}

/** Armazenamento em memória: testes e ensaios locais (nunca usado em produção). */
export function memoryStore(): ObjectStore & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(k, b, hash) { if (sha256(b) !== hash) throw new Error('hash divergente'); objects.set(k, new Uint8Array(b)); },
    async head(k) { const b = objects.get(k); return b ? { size: b.byteLength } : null; },
    async get(k) { return objects.get(k) ?? null; },
    async delete(k) { objects.delete(k); },
  };
}

/**
 * Valida um JPEG de captura ao vivo e devolve uma cópia sem metadados: só SOI, tabelas, quadro e dados de imagem.
 * Remove EXIF/GPS/XMP/ICC (APP1–APP15) e comentários; recusa formatos falsificados, progressivos (o canvas não gera),
 * dimensões acima do limite e arquivos truncados. Não decodifica pixels (a recodificação é feita pelo canvas do aparelho).
 */
export function sanitizeJpeg(input: Uint8Array): { bytes: Uint8Array; width: number; height: number } {
  const b = input;
  if (b.byteLength < MIN_BYTES || b.byteLength > PHOTO_MAX_BYTES) throw new Error('tamanho');
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('formato');
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2, width = 0, height = 0, sos = false;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) throw new Error('estrutura');
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd9) throw new Error('sem imagem');
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) throw new Error('truncado');
    const seg = b.subarray(i, i + 2 + len);
    if (m === 0xc2 || m === 0xc1 || (m >= 0xc3 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)) throw new Error('codificação');
    if (m === 0xc0) {
      height = (seg[5] << 8) | seg[6]; width = (seg[7] << 8) | seg[8];
      if (!width || !height || Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS) throw new Error('dimensão');
    }
    const keep = m === 0xe0 || m === 0xdb || m === 0xc4 || m === 0xdd || m === 0xc0 || m === 0xda;
    if (!keep && !((m >= 0xe1 && m <= 0xef) || m === 0xfe)) throw new Error('segmento');
    if (keep) out.push(seg);
    i += 2 + len;
    if (m === 0xda) { sos = true; break; }
  }
  if (!sos || !width) throw new Error('sem imagem');
  // Dados entrópicos até o EOI final (o canvas gera baseline com um único scan).
  const end = b.length - 2;
  if (b[end] !== 0xff || b[end + 1] !== 0xd9) throw new Error('truncado');
  out.push(b.subarray(i, b.length));
  const total = out.reduce((n, p) => n + p.byteLength, 0);
  const bytes = new Uint8Array(total);
  let o = 0; for (const p of out) { bytes.set(p, o); o += p.byteLength; }
  return { bytes, width, height };
}
