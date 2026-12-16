// Serviços adicionais na área de assinatura: pedido avulso imediato (valor fixo, pagamento único,
// separado da mensalidade e permitido no mês grátis) e pedido de orçamento à equipe comercial.
import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { api, rpc } from '../../lib/api';
import { AddonService, loadAddons } from '../../lib/catalog';
import { brl, dateTime } from '../../lib/format';
import { Alert, Badge, Button, Card, useAction } from '../../components/ui';

type AddonOrder = { id: string; status: 'pending' | 'paid' | 'canceled' | 'review'; amount_cents: number; items: { code: string; name: string; amount_cents: number }[];
  checkout_url: string | null; link_state: string; created_at: string; paid_at: string | null };

const STATUS: Record<AddonOrder['status'], [string, 'success' | 'warning' | 'danger' | 'neutral']> = {
  pending: ['Aguardando pagamento', 'warning'], paid: ['Pago', 'success'], review: ['Em conferência', 'danger'], canceled: ['Cancelado', 'neutral'],
};

export function AddonsCard({ tenantId, tz, canPay }: { tenantId: string; tz: string; canPay: boolean }) {
  const [catalog, setCatalog] = useState<AddonService[]>([]);
  const [orders, setOrders] = useState<AddonOrder[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: 'info' | 'warning' | 'success'; text: string } | null>(
    new URLSearchParams(location.search).get('adicional') ? { tone: 'info', text: 'Pagamento de serviço adicional enviado ao Asaas. A confirmação chega em alguns instantes; atualize a página se ainda aparecer pendente.' } : null);
  const { busy, run } = useAction();

  const reload = () => supabase.from('addon_orders').select('id, status, amount_cents, items, checkout_url, link_state, created_at, paid_at')
    .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(10).then(({ data }) => setOrders((data || []) as AddonOrder[]));
  useEffect(() => { loadAddons().then(setCatalog); void reload(); }, [tenantId]); // eslint-disable-line react-hooks/exhaustive-deps

  const taken = new Set(orders.filter((o) => o.status === 'paid' || o.status === 'review').flatMap((o) => o.items.map((i) => i.code)));
  const fixed = catalog.filter((a) => a.pricing === 'fixed');
  const quote = catalog.filter((a) => a.pricing === 'quote');
  const pending = orders.find((o) => o.status === 'pending');
  const total = fixed.filter((a) => picked.includes(a.code)).reduce((t, a) => t + (a.amount_cents || 0), 0);
  const toggle = (code: string) => setPicked((p) => (p.includes(code) ? p.filter((c) => c !== code) : [...p, code]));

  const pay = (codes: string[]) => run(async () => {
    setMsg(null);
    const r = await api<{ checkoutUrl?: string; error?: string }>('/api/billing/addon_checkout', { tenantId, codes });
    if (r.checkoutUrl) { location.href = r.checkoutUrl; return; }
    setMsg({ tone: 'warning', text: r.error || 'Não foi possível gerar o pagamento agora.' });
  });
  const cancel = (id: string) => confirm('Cancelar este pedido de serviços adicionais? Se o link já tiver sido pago, a equipe confere e devolve.') && run(async () => {
    await rpc('addon_order_cancel', { p_order: id }); await reload();
  }, 'Pedido cancelado.');
  const askQuote = (a: AddonService) => run(async () => {
    const r = await rpc<{ replayed: boolean }>('addon_interest_register', { p_tenant: tenantId, p_codes: [a.code], p_note: null });
    setMsg({ tone: 'success', text: r.replayed ? `O pedido de orçamento de ${a.name} já está com a equipe comercial.` : `Pedido de orçamento de ${a.name} enviado à equipe comercial. Retornaremos pelo e-mail do síndico.` });
  });

  if (!catalog.length) return null;
  return (
    <Card className="space-y-4" data-tour="assinatura-adicionais">
      <div>
        <p className="font-semibold">Serviços adicionais (opcionais)</p>
        <p className="text-sm text-muted">Não fazem parte da mensalidade. Os de valor fixo são pagos uma única vez, em pedido separado, e podem ser contratados durante o mês grátis.</p>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {pending && <div className="rounded-xl bg-surface-2 p-3 text-sm space-y-2">
        <p><strong>Pedido aberto:</strong> {pending.items.map((i) => i.name).join(', ')} — {brl(pending.amount_cents)} (pagamento único).</p>
        {canPay && <div className="flex flex-wrap gap-2">
          <Button loading={busy} onClick={() => pay(pending.items.map((i) => i.code))}>Pagar {brl(pending.amount_cents)}</Button>
          <Button variant="ghost" loading={busy} onClick={() => cancel(pending.id)}>Cancelar pedido</Button>
        </div>}
      </div>}
      {canPay && !pending && fixed.some((a) => !taken.has(a.code)) && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Contratar agora</legend>
          {fixed.filter((a) => !taken.has(a.code)).map((a) => (
            <label key={a.code} className="flex gap-3 items-start min-h-11 text-sm cursor-pointer">
              <input type="checkbox" className="mt-1 w-5 h-5 shrink-0" checked={picked.includes(a.code)} onChange={() => toggle(a.code)} />
              <span><strong>{a.name}</strong> — {brl(a.amount_cents || 0)}, pagamento único{a.description && <span className="block text-muted">{a.description}</span>}</span>
            </label>
          ))}
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-sm border-t border-line pt-2">
            <dt>Serviços adicionais (cobrança única agora)</dt><dd className="text-right font-semibold">{brl(total)}</dd>
            <dt className="text-muted">Mensalidade</dt><dd className="text-right text-muted">inalterada</dd>
          </dl>
          <Button disabled={!picked.length} loading={busy} onClick={() => pay(picked)}>Gerar pagamento ({brl(total)})</Button>
          <p className="text-xs text-muted">Checkout seguro do Asaas (Pix ou cartão). O pagamento não altera a assinatura nem o mês grátis.</p>
        </fieldset>
      )}
      {quote.length > 0 && <div className="space-y-2">
        <p className="text-sm font-semibold">Sob orçamento</p>
        <ul className="grid sm:grid-cols-3 gap-2">{quote.map((a) => (
          <li key={a.code} className="rounded-xl border border-line p-3 flex flex-col gap-2 text-sm">
            <span className="font-semibold">{a.name}</span>
            {a.description && <span className="text-muted">{a.description}</span>}
            {canPay && <Button variant="secondary" className="mt-auto" loading={busy} onClick={() => askQuote(a)}>Solicitar orçamento</Button>}
          </li>))}</ul>
      </div>}
      {orders.filter((o) => o.status !== 'pending').length > 0 && <ul className="divide-y divide-line text-sm">
        {orders.filter((o) => o.status !== 'pending').map((o) => (
          <li key={o.id} className="py-2 flex flex-wrap justify-between gap-2">
            <span>{o.items.map((i) => i.name).join(', ')} · {brl(o.amount_cents)} · {dateTime(o.paid_at || o.created_at, tz)}</span>
            <Badge tone={STATUS[o.status][1]}>{STATUS[o.status][0]}</Badge>
          </li>))}
      </ul>}
    </Card>
  );
}
