/**
 * POST /api/billing/checkout  { tenantId, provider? }
 * Gestor com permissão de faturamento gera (ou reaproveita) o link de pagamento
 * do pedido aberto. Preço, plano e período vêm do banco — nada do navegador.
 * Durante o mês grátis a RPC recusa (não há cobrança antecipada).
 *
 * Asaas e InfinitePay convivem: quando ASAAS_* está configurado, Asaas é o padrão
 * de novos checkouts, mas InfinitePay permanece selecionável e todos os pedidos
 * existentes preservam seu provedor original.
 */
import { handler, json, readJson, isUuid, HttpError } from '../_lib/http.js';
import { requireUser, serviceClient, rpcError } from '../_lib/supabase.js';
import { appUrl } from '../_lib/env.js';
import { createCheckoutLink, ProviderError } from '../_lib/infinitepay.js';
import { asaasEnabled, createAsaasCheckout } from '../_lib/asaas.js';

export type PaymentProvider = 'asaas' | 'infinitepay';

const BUSY: Record<string, string> = {
  in_progress: 'O link de pagamento está sendo gerado. Aguarde alguns segundos e tente de novo.',
  ambiguous: 'Não conseguimos confirmar a criação do link de pagamento. Nossa equipe vai conferir; tente novamente mais tarde ou fale com o suporte.',
  not_open: 'Este pedido não está mais aberto para pagamento. Atualize a página.',
  provider_locked: 'Este pedido já possui tentativa de pagamento em outro provedor. Conclua ou aguarde a conferência.',
};

function pickProvider(requested?: unknown): PaymentProvider {
  const asaas = asaasEnabled();
  const infinite = Boolean(process.env.INFINITEPAY_HANDLE);
  if (requested === 'asaas') {
    if (!asaas) throw new HttpError(400, 'Pagamento por Asaas não está habilitado neste ambiente.');
    return 'asaas';
  }
  if (requested === 'infinitepay') {
    if (!infinite) throw new HttpError(400, 'Pagamento por InfinitePay não está habilitado neste ambiente.');
    return 'infinitepay';
  }
  if (requested !== undefined) throw new HttpError(400, 'Provedor de pagamento inválido.');
  const def = process.env.BILLING_DEFAULT_PROVIDER;
  if (def === 'infinitepay' && infinite) return 'infinitepay';
  if (asaas) return 'asaas';
  return 'infinitepay';
}

export function billingProviders() {
  const asaas = asaasEnabled();
  const infinitepay = Boolean(process.env.INFINITEPAY_HANDLE);
  const defaultProvider: PaymentProvider = process.env.BILLING_DEFAULT_PROVIDER === 'infinitepay' && infinitepay
    ? 'infinitepay' : asaas ? 'asaas' : 'infinitepay';
  return { providers: [...(asaas ? ['asaas'] : []), ...(infinitepay ? ['infinitepay'] : [])], defaultProvider };
}

export const POST = handler(async (request) => {
  const { tenantId, provider: requested } = await readJson(request, 2048);
  if (!isUuid(tenantId)) throw new HttpError(400, 'Condomínio inválido.');
  const provider = pickProvider(requested);
  const { client, user } = await requireUser(request);

  const { data: order, error } = await client.rpc('prepare_proposal_billing', { p_tenant: tenantId });
  if (error) rpcError(error);

  const base = appUrl();
  const svc = serviceClient();
  const attempt = crypto.randomUUID();
  const useProviderRpc = provider === 'asaas' || requested !== undefined;
  const { data: claim, error: claimError } = useProviderRpc
    ? await svc.rpc('claim_checkout_provider', { p_order: order.order_id, p_attempt: attempt, p_provider: provider })
    : await svc.rpc('claim_checkout_link', { p_order: order.order_id, p_attempt: attempt });
  if (claimError) throw new Error(claimError.message);
  if (!claim.claimed) {
    if (claim.reason === 'ready' && claim.checkout_url) {
      return json({ orderId: order.order_id, checkoutUrl: claim.checkout_url, provider: claim.provider || provider, reused: true });
    }
    return json({ orderId: order.order_id, error: BUSY[claim.reason] || 'Tente novamente em instantes.' }, 409);
  }

  const finish = async (state: 'ready' | 'failed' | 'ambiguous', url: string | null = null, asaasId: string | null = null) => {
    const { data: ok, error: e } = useProviderRpc
      ? await svc.rpc('finish_checkout_provider', { p_order: order.order_id, p_attempt: attempt, p_url: url, p_state: state, p_asaas_checkout: asaasId })
      : await svc.rpc('finish_checkout_link', { p_order: order.order_id, p_attempt: attempt, p_url: url, p_state: state });
    if (e || ok !== true) throw new Error(`Falha ao registrar link (${state}): ${e?.message || 'tentativa substituída'}`);
  };

  let url: string;
  let asaasId: string | null = null;
  try {
    const redirectUrl = `${base}/checkout/retorno?pedido=${order.order_id}`;
    if (provider === 'asaas') {
      const created = await createAsaasCheckout({
        orderNsu: order.order_nsu,
        amountCents: order.amount_cents,
        description: order.description,
        redirectUrl,
      });
      url = created.url;
      asaasId = created.id;
    } else {
      url = await createCheckoutLink({
        orderNsu: order.order_nsu,
        amountCents: order.amount_cents,
        description: order.description,
        redirectUrl,
        webhookUrl: `${base}/api/webhooks/infinitepay`,
        customer: user.email ? { email: user.email } : undefined,
      });
    }
  } catch (e) {
    if (e instanceof ProviderError) {
      await finish(e.ambiguous ? 'ambiguous' : 'failed');
      return json({ orderId: order.order_id, error: e.ambiguous ? BUSY.ambiguous : e.message }, 502);
    }
    await finish('ambiguous');
    throw e;
  }
  await finish('ready', url, asaasId);
  return json({ orderId: order.order_id, checkoutUrl: url, provider, reused: false });
});
