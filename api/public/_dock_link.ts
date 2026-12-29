/**
 * POST /api/public/dock-link — link de UMA carga: o motorista informa a previsão de chegada e vê só o próprio atendimento.
 *   { token, action: 'peek' }                          -> situação e estimativa
 *   { token, action: 'eta', eta_at, request }          -> grava a previsão; repetir `request` não grava de novo
 * A ficha vem no corpo (na página ela fica depois do #, que o navegador não envia). Aqui vira hash: nem banco nem log a recebem.
 * Nada nesta rota admite entrada, muda a situação da carga ou mostra a fila.
 */
import { HttpError, json, readJson, sha256Hex } from '../_lib/http.js';
import { serviceClient } from '../_lib/supabase.js';

const hits = new Map<string, { n: number; at: number }>();
function limit(key: string, max: number) {
  const now = Date.now(), a = hits.get(key);
  if (hits.size > 5000) hits.clear();
  if (!a || now - a.at > 60_000) { hits.set(key, { n: 1, at: now }); return; }
  if (++a.n > max) throw new HttpError(429, 'Muitas tentativas. Aguarde um minuto.');
}
const KEEP = ['ok', 'replayed', 'invalid', 'revoked', 'expired', 'closed', 'place', 'timezone', 'dock', 'cargo', 'starts_at', 'ends_at', 'expires_at', 'eta_at', 'est_start', 'updated_at', 'as_of', 'can_update'];

export async function POST(request: Request): Promise<Response> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'Envie JSON.');
  limit('ip:' + (request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local'), 60);
  const b = await readJson<Record<string, unknown>>(request, 1024);
  if (!b || typeof b !== 'object' || typeof b.token !== 'string' || !/^[0-9a-f]{64}$/.test(b.token)) throw new HttpError(400, 'Link inválido.');
  if (b.action !== 'peek' && b.action !== 'eta') throw new HttpError(400, 'Ação inválida.');
  const data: Record<string, string> = {};
  if (b.action === 'eta') {
    if (typeof b.request !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(b.request)) throw new HttpError(400, 'Requisição inválida.');
    if (typeof b.eta_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(b.eta_at) || Number.isNaN(Date.parse(b.eta_at))) throw new HttpError(400, 'Informe a hora prevista.');
    data.request = b.request; data.eta_at = b.eta_at;
  }
  const hash = await sha256Hex(b.token);
  limit('link:' + hash, 30);
  const { data: r, error } = await serviceClient().rpc('dock_link', { p_hash: hash, p_action: b.action, p_data: data });
  if (error) {
    if (['P0001', '22023'].includes(error.code || '')) throw new HttpError(409, error.message);
    console.error('[dock-link]', error.code); // só o código: a mensagem pode citar dados
    throw new HttpError(503, 'Não foi possível atualizar agora. Tente de novo ou ligue para a portaria.');
  }
  // Lista fechada de campos: um campo novo no banco não aparece ao motorista por engano.
  return json(Object.fromEntries(KEEP.filter((k) => r && r[k] !== undefined).map((k) => [k, r[k]])));
}
