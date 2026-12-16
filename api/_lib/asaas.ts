import { timingSafeEqual, createHash } from 'node:crypto';
import { ProviderError } from './infinitepay.js';

function config() {
  const production = process.env.ASAAS_ENV === 'production';
  const key = process.env.ASAAS_API_KEY || '';
  if ((!production && process.env.ASAAS_ENV !== 'sandbox') || !key.startsWith(production ? '$aact_prod_' : '$aact_hmlg_') || (process.env.VERCEL_ENV === 'production' && !production) || (process.env.VERCEL_ENV === 'preview' && production) || (process.env.ASAAS_WEBHOOK_TOKEN || '').length < 32) return null;
  return { key, api: production ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3', site: production ? 'https://www.asaas.com' : 'https://sandbox.asaas.com' };
}
export const asaasEnabled = () => !!config();
export function validAsaasToken(request: Request) {
  if (!config()) return false;
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(request.headers.get('asaas-access-token') || ''), hash(process.env.ASAAS_WEBHOOK_TOKEN!));
}
async function call(path: string, body?: object) {
  const cfg = config(); if (!cfg) throw new ProviderError('Asaas não configurado.');
  let r: Response;
  try { r = await fetch(cfg.api + path, { method: body ? 'POST' : 'GET', headers: { access_token: cfg.key, 'Content-Type': 'application/json', 'User-Agent': 'BillingClient/1.0' }, redirect: 'error', signal: AbortSignal.timeout(12000), ...(body && {body: JSON.stringify(body)}) }); }
  catch { throw new ProviderError('Asaas não confirmou a operação.', true); }
  if (!r.ok) throw new ProviderError(`Asaas não confirmou a operação (HTTP ${r.status}).`, r.status >= 500 || r.status === 408);
  try { return await r.json(); } catch { throw new ProviderError('Resposta incompleta do Asaas.', true); }
}
export async function createAsaasCheckout(i: { orderNsu: string; amountCents: number; description: string; redirectUrl: string; itemName?: string }) {
  if (!Number.isSafeInteger(i.amountCents) || i.amountCents <= 0) throw new ProviderError('Valor do pedido inválido.');
  const d = await call('/checkouts', { billingTypes: ['PIX','CREDIT_CARD'], chargeTypes: ['DETACHED'], minutesToExpire: 1440, externalReference: i.orderNsu,
    callback: { successUrl: i.redirectUrl, cancelUrl: i.redirectUrl, expiredUrl: i.redirectUrl }, items: [{ name: (i.itemName || 'Assinatura Portaria Prime').slice(0, 30), description: i.description.slice(0, 150), quantity: 1, value: i.amountCents / 100, imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=' }] });
  const id = d?.id;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ProviderError('Checkout Asaas sem ID válido.', true);
  const origin = config()!.site;
  const canonical = new URL('/checkoutSession/show', origin === 'https://www.asaas.com' ? 'https://asaas.com' : origin);
  canonical.searchParams.set('id', id);
  if (d.link == null) return { id, url: canonical.href };
  let url: URL; try { url = new URL(d.link); } catch { throw new ProviderError('Link Asaas inválido.', true); }
  // O Asaas passou a devolver um prefixo numérico de conta no caminho (ex.: /000/checkoutSession/show/<id>, visto em produção
  // em 16/12/2026). Aceita só esse prefixo de dígitos; domínio e id continuam conferidos.
  const path = url.pathname.replace(/^\/\d{1,6}(?=\/checkoutSession\/)/, '');
  const queryForm = path === '/checkoutSession/show' && url.search === `?id=${id}`;
  const pathForm = path === `/checkoutSession/show/${id}` && !url.search;
  if (![origin, canonical.origin].includes(url.origin) || url.username || url.password || url.hash || !(queryForm || pathForm)) throw new ProviderError('Checkout Asaas não confirmado.', true);
  return { id, url: url.href };
}
export async function getAsaasPayment(id: string) {
  if (!/^pay_[\w-]{1,90}$/.test(id)) throw new Error('Cobrança inválida.');
  const d = await call(`/payments/${encodeURIComponent(id)}`);
  if (!d || d.id !== id || typeof d.status !== 'string') throw new Error('Resposta de cobrança inválida.');
  return d as { id: string; status: string; value: number; checkoutSession?: string; billingType: string; deleted?: boolean; externalReference?: string };
}
