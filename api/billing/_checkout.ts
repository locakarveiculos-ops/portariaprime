/**
 * POST /api/billing/checkout  { tenantId, provider? }
 * Gestor com permissão de faturamento gera (ou reaproveita) o link de pagamento
 * do pedido aberto. Preço, plano e período vêm do banco — nada do navegador.
 * Durante o mês grátis a RPC recusa (não há cobrança antecipada).
 *
 * Quais meios recebem e qual é o padrão: decisão da administração global (tabela
 * billing_provider_settings), limitada ao que está configurado no servidor. Pedidos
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

/** Meios que podem receber agora: ligados pela administração E configurados no servidor. */
export async function billingProviders(svc = serviceClient()) {
  const configured: Record<PaymentProvider, boolean> = { asaas: asaasEnabled(), infinitepay: Boolean(process.env.INFINITEPAY_HANDLE) };
  const { data, error } = await svc.rpc('billing_provider_config');
  if (error || !data) throw new HttpError(503, 'Não foi possível consultar os meios de pagamento. Tente novamente.');
  const providers = ((data.enabled || []) as PaymentProvider[]).filter((p) => configured[p])
    .sort((a, b) => (a === 'asaas' ? -1 : b === 'asaas' ? 1 : 0));
  const defaultProvider = providers.includes(data.default) ? data.default as PaymentProvider : providers[0] ?? null;
  return { providers, defaultProvider };
}

async function pickProvider(requested?: unknown): Promise<PaymentProvider> {
  const { providers, defaultProvider } = await billingProviders();
  if (requested === undefined) {
    if (!defaultProvider) throw new HttpError(503, 'Pagamento indisponível no momento. Fale com o suporte.');
    return defaultProvider;
  }
  if (requested !== 'asaas' && requested !== 'infinitepay') throw new HttpError(400, 'Provedor de pagamento inválido.');
  if (!providers.includes(requested)) throw new HttpError(400, `Pagamento por ${requested === 'asaas' ? 'Asaas' : 'InfinitePay'} não está habilitado.`);
  return requested;
}

export const POST = handler(async (request) => {
  const { tenantId, provider: requested } = await readJson(request, 2048);
  if (!isUuid(tenantId)) throw new HttpError(400, 'Condomínio inválido.');
  const provider = await pickProvider(requested);
  const { client, user } = await requireUser(request);

  const { data: order, error } = await client.rpc('prepare_proposal_billing', { p_tenant: tenantId });
  if (error) rpcError(error);

  const base = appUrl();
  const svc = serviceClient();
  const attempt = crypto.randomUUID();
  // Reserva o pedido para UM provedor: pedido aberto com tentativa em outro provedor não troca às cegas.
  const { data: claim, error: claimError } = await svc.rpc('claim_checkout_provider', { p_order: order.order_id, p_attempt: attempt, p_provider: provider });
  if (claimError) throw new Error(claimError.message);
  if (!claim.claimed) {
    if (claim.reason === 'ready' && claim.checkout_url) {
      return json({ orderId: order.order_id, checkoutUrl: claim.checkout_url, provider: claim.provider || provider, reused: true });
    }
    return json({ orderId: order.order_id, error: BUSY[claim.reason] || 'Tente novamente em instantes.' }, 409);
  }

  const finish = async (state: 'ready' | 'failed' | 'ambiguous', url: string | null = null, asaasId: string | null = null) => {
    const { data: ok, error: e } = await svc.rpc('finish_checkout_provider', { p_order: order.order_id, p_attempt: attempt, p_url: url, p_state: state, p_asaas_checkout: asaasId });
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

/**
 * POST /api/billing/addon_checkout  { tenantId, codes: string[] }
 * Serviços adicionais de valor fixo (implantação, treinamento): pedido avulso imediato, separado da
 * mensalidade e permitido no mês grátis. Valor e itens vêm do catálogo (addon_services) no banco.
 * Só Asaas (meio padrão de checkouts novos); o pagamento é conferido no Asaas e nunca mexe na assinatura.
 */
export const POST_ADDON = handler(async (request) => {
  const { tenantId, codes } = await readJson(request, 2048);
  if (!isUuid(tenantId)) throw new HttpError(400, 'Condomínio inválido.');
  if (!Array.isArray(codes) || codes.length < 1 || codes.length > 10 || !codes.every((c) => typeof c === 'string' && /^[a-z0-9_]{3,40}$/.test(c))) {
    throw new HttpError(400, 'Escolha ao menos um serviço adicional.');
  }
  const { providers } = await billingProviders();
  if (!providers.includes('asaas')) throw new HttpError(503, 'Pagamento de serviços adicionais indisponível no momento. Fale com o suporte.');
  const { client } = await requireUser(request);
  const { data: order, error } = await client.rpc('addon_order_prepare', { p_tenant: tenantId, p_codes: codes });
  if (error) rpcError(error);

  const svc = serviceClient();
  const attempt = crypto.randomUUID();
  const { data: claim, error: claimError } = await svc.rpc('addon_checkout_claim', { p_order: order.order_id, p_attempt: attempt });
  if (claimError) throw new Error(claimError.message);
  if (!claim.claimed) {
    if (claim.reason === 'ready' && claim.checkout_url) return json({ orderId: order.order_id, checkoutUrl: claim.checkout_url, reused: true });
    return json({ orderId: order.order_id, error: BUSY[claim.reason] || 'Tente novamente em instantes.' }, 409);
  }
  const finish = async (state: 'ready' | 'failed' | 'ambiguous', url: string | null = null, asaasId: string | null = null) => {
    const { data: ok, error: e } = await svc.rpc('addon_checkout_finish', { p_order: order.order_id, p_attempt: attempt, p_state: state, p_url: url, p_asaas_checkout: asaasId });
    if (e || ok !== true) throw new Error(`Falha ao registrar link (${state}): ${e?.message || 'tentativa substituída'}`);
  };
  try {
    const created = await createAsaasCheckout({
      orderNsu: order.order_nsu,
      amountCents: order.amount_cents,
      description: order.description,
      itemName: 'Serviços adicionais',
      redirectUrl: `${appUrl()}/c/${encodeURIComponent(order.slug)}/configuracoes?m=plano&adicional=${order.order_id}`,
    });
    await finish('ready', created.url, created.id);
    return json({ orderId: order.order_id, checkoutUrl: created.url, reused: false });
  } catch (e) {
    if (e instanceof ProviderError) {
      await finish(e.ambiguous ? 'ambiguous' : 'failed');
      return json({ orderId: order.order_id, error: e.ambiguous ? BUSY.ambiguous : e.message }, 502);
    }
    await finish('ambiguous').catch(() => undefined);
    throw e;
  }
});
