/**
 * Entrada de eventos de fornecedores (manutenção, financeiro do condomínio, armário, logística).
 *   POST /api/totem/integration  header X-Integration-Key  { event_id, type, version, subject, occurred_at, data }
 * A chave identifica a integração E o condomínio: nada no corpo escolhe o cliente. Repetir o mesmo event_id devolve o
 * mesmo estado. Resposta 200 para evento recebido (mesmo com falha de processamento, que fica na fila); 4xx só para
 * chave inválida ou evento fora do contrato.
 */
import { HttpError, json, readJson, sha256Hex } from '../_lib/http.js';
import { rpcError, serviceClient } from '../_lib/supabase.js';

export async function integration(request: Request, limit: (key: string, max: number) => void): Promise<Response> {
  const key = request.headers.get('x-integration-key') || '';
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(key)) throw new HttpError(401, 'Integração não autorizada.');
  const hash = await sha256Hex(key);
  limit('integ:' + hash, 300);
  const b = await readJson(request, 16 * 1024);
  const { data, error } = await serviceClient().rpc('integration_receive', { p_secret_hash: hash,
    p_event: { event_id: b.event_id, type: b.type, version: b.version, subject: b.subject, occurred_at: b.occurred_at, data: b.data } });
  if (error) {
    if (error.code === '42501') throw new HttpError(401, 'Integração não autorizada.');
    rpcError(error);
  }
  return json(data);
}
