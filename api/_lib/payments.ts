import type { SupabaseClient } from '@supabase/supabase-js';
import { paymentCheck } from './infinitepay.js';
import { getAsaasPayment } from './asaas.js';

const ASAAS_PAID = new Set(['RECEIVED', 'CONFIRMED']);
const ASAAS_TERMINAL = new Set(['REFUNDED', 'REFUND_REQUESTED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL']);

/**
 * Verifica no provedor e, se pago, aplica de forma atômica/idempotente no banco.
 * Nunca ativa nada só com dados recebidos do navegador ou do webhook.
 */
export async function verifyAndApply(
  svc: SupabaseClient,
  ids: { orderNsu: string; transactionNsu: string; slug: string; receiptUrl?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<{ result: string; reason?: string }> {
  const check = await paymentCheck(ids, fetchImpl);
  if (!check.success) return { result: 'not_found' };
  if (!check.paid) return { result: 'pending' };
  const { data, error } = await svc.rpc('apply_verified_payment', {
    p_order_nsu: ids.orderNsu,
    p_transaction_nsu: ids.transactionNsu,
    p_slug: ids.slug,
    p_amount: check.amount,
    p_paid_amount: check.paid_amount,
    p_installments: check.installments,
    p_capture_method: check.capture_method,
    p_receipt_url: ids.receiptUrl || null,
  });
  if (error) throw new Error(error.message);
  return data as { result: string; reason?: string };
}

export async function verifyAndApplyAsaas(
  svc: SupabaseClient,
  paymentId: string,
): Promise<{ result: string; reason?: string }> {
  const p = await getAsaasPayment(paymentId);
  if (p.deleted || ASAAS_TERMINAL.has(p.status)) return { result: 'ignored' };
  if (!ASAAS_PAID.has(p.status)) return { result: 'pending' };
  const cents = typeof p.value === 'number' && Number.isFinite(p.value) ? Math.round(p.value * 100) : 0;
  // Serviços adicionais (pedido avulso "ad-"): conferidos à parte e nunca tocam a assinatura.
  // A referência vem do próprio Asaas (cobrança consultada acima), não do webhook.
  const rpcName = /^ad-[0-9a-f]{32}$/.test(p.externalReference || '') ? 'apply_verified_addon_payment' : 'apply_verified_asaas_payment';
  const { data, error } = await svc.rpc(rpcName, {
    p_checkout_id: p.checkoutSession || null,
    p_order_nsu: p.externalReference || null,
    p_payment_id: p.id,
    p_amount_cents: cents,
    p_billing_type: p.billingType || 'PIX',
  });
  if (error) throw new Error(error.message);
  return data as { result: string; reason?: string };
}
