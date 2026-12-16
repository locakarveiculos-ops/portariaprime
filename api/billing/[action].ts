/**
 * Rotas de cobrança numa única função (limite de funções do plano Vercel Hobby).
 * URLs: /api/billing/checkout (POST), /api/billing/addon_checkout (POST), /api/billing/order (GET), /api/billing/reconcile (POST).
 * Arquivos com "_" não viram rota na Vercel.
 */
import { handler, json, HttpError } from '../_lib/http.js';
import { POST as checkout, POST_ADDON as addonCheckout, billingProviders } from './_checkout.js';
import { GET as order } from './_order.js';
import { POST as reconcile } from './_reconcile.js';
import { contractAction } from './_contract.js';
import { comodatoAction } from './_comodato.js';

const action = (r: Request) => new URL(r.url).pathname.split('/').pop();
const COMODATO = new Set(['comodato_term_pdf', 'comodato_term_send', 'comodato_term_sync']);
const CONTRACT = new Set(['contract_accept', 'contract_verify', 'contract_code', 'contract_pdf', 'contract_resend', 'contract_sync', 'contract_signed_pdf', 'contract_original_pdf']);

export const POST = handler(async (request) => {
  const a = action(request);
  if (a === 'checkout') return checkout(request);
  if (a === 'addon_checkout') return addonCheckout(request);
  if (a === 'reconcile') return reconcile(request);
  if (a && CONTRACT.has(a)) return contractAction(a, request);
  if (a && COMODATO.has(a)) return comodatoAction(a, request);
  throw new HttpError(404, 'Ação desconhecida.');
});
export const GET = handler(async (request) => {
  const a = action(request);
  if (a === 'order') return order(request);
  if (a === 'providers') return json(await billingProviders());
  throw new HttpError(404, 'Ação desconhecida.');
});
