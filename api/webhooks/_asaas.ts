import { json, readJson } from '../_lib/http.js';
import { serviceClient } from '../_lib/supabase.js';
import { asaasEnabled, validAsaasToken } from '../_lib/asaas.js';
// A verificação financeira ocorre no worker, depois da gravação durável do evento.

const PAID = new Set(['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED']);

export async function asaasWebhook(request: Request) {
  if (!asaasEnabled() || !validAsaasToken(request)) return json({ ok: false }, 401);
  const raw = await readJson(request, 16 * 1024).catch(() => null);
  const event = typeof raw?.event === 'string' ? raw.event : '';
  const eventId = typeof raw?.id === 'string' && /^[\w:-]{4,120}$/.test(raw.id) ? raw.id : null;
  const payId = typeof raw?.payment?.id === 'string' && /^pay_[\w-]{1,90}$/.test(raw.payment.id) ? raw.payment.id : null;
  if (!eventId || !event) return json({ ok: false }, 400);
  if (!PAID.has(event)) return json({ ok: true, ignored: true });
  if (!payId) return json({ ok: false }, 400);

  const svc = serviceClient();
  const { data: inserted, error } = await svc.from('payment_events').upsert({
    source: 'webhook',
    dedupe_key: `asaas:${eventId}`,
    order_nsu: typeof raw?.payment?.externalReference === 'string' ? raw.payment.externalReference.slice(0, 120) : null,
    transaction_nsu: `asaas:${payId}`,
    payload: { provider: 'asaas', event, event_id: eventId, payment_id: payId },
  }, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id');
  if (error) return json({ ok: false }, 503);
  return json(inserted?.length ? { ok: true } : { ok: true, duplicate: true });
}
