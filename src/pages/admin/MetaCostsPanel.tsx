import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { dateTime, download, toCsv } from '../../lib/format';
import { addByCurrency, byEvent, CATEGORY_LABEL, CostTenant, MetaCosts, money, moneyMap, Summary, summarize } from '../../lib/meta-costs';
import { Alert, Badge, Button, Card, Field, Select, Spinner } from '../../components/ui';

const int = (n: number) => n.toLocaleString('pt-BR');
const monthName = (m: string) => new Date(`${m.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
function lastMonths(n: number): string[] {
  const [y, m] = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).split('-').map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 10));
}

/** Uma barra por dia (uma só série). Passar o mouse, tocar ou usar as setas mostra o valor do dia. */
function DailyBars({ days, currency }: { days: Summary['days']; currency: string }) {
  const [i, setI] = useState<number | null>(null);
  const max = Math.max(...days.map((d) => d.cost), 0);
  const cur = days[i ?? days.length - 1];
  if (!max) return <p className="text-sm text-muted">Nenhum custo informado pela Meta neste mês.</p>;
  const move = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault(); setI((v) => Math.min(days.length - 1, Math.max(0, (v ?? days.length - 1) + step)));
  };
  return (
    <div>
      <p className="text-sm" aria-live="polite"><strong>{shortDay(cur.day)}</strong>: {money(cur.cost, currency)} · {int(cur.volume)} mensagens</p>
      <div className="mt-2 flex gap-2">
        <div aria-hidden className="flex h-36 w-16 shrink-0 flex-col justify-between text-right text-xs text-muted tabular-nums"><span>{money(max, currency)}</span><span>{money(0, currency)}</span></div>
        <div tabIndex={0} role="group" aria-label={`Custo por dia, ${days.length} dias. Use as setas para percorrer.`} onKeyDown={move} onMouseLeave={() => setI(null)}
          className="flex h-36 min-w-0 flex-1 items-end gap-0.5 border-b border-line rounded-sm focus:outline-none focus:ring-2 focus:ring-accent">
          {days.map((d, k) => (
            <div key={d.day} aria-hidden onMouseEnter={() => setI(k)} onClick={() => setI(k)} className="flex h-full min-w-0 flex-1 items-end">
              <div className="w-full rounded-t" style={{ height: `${d.cost ? Math.max(1.5, (d.cost / max) * 100) : 0}%`, background: 'var(--c-accent)', opacity: i == null || i === k ? 1 : 0.45 }} />
            </div>
          ))}
        </div>
      </div>
      <div aria-hidden className="ml-[4.5rem] mt-1 flex justify-between text-xs text-muted"><span>{shortDay(days[0].day)}</span><span>{shortDay(days[days.length - 1].day)}</span></div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-xl border border-line p-3"><p className="text-sm text-muted">{label}</p><p className="text-xl font-semibold tabular-nums">{value}</p>{note && <p className="text-xs text-muted">{note}</p>}</div>;
}

function Quota({ used, limit }: { used: number; limit: number | null }) {
  if (!limit) return <span>{int(used)} avisos</span>;
  const pct = Math.round((used / limit) * 100);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2"><span className="tabular-nums">{int(used)} de {int(limit)} ({pct}%)</span>
        {pct >= 100 ? <Badge tone="danger">Esgotada: envio parado</Badge> : pct >= 80 && <Badge tone="warning">Perto do limite</Badge>}</div>
      <div aria-hidden className="h-2 rounded-full bg-surface-2"><div className="h-2 rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: 'var(--c-accent)' }} /></div>
    </div>
  );
}

function TenantCard({ t, s, current }: { t: CostTenant; s: Summary; current: boolean }) {
  const events = byEvent(t);
  const categories = Object.values(t.rows.reduce<Record<string, { name: string; volume: number; cost: number | null }>>((a, r) => {
    const c = a[r.category] ||= { name: CATEGORY_LABEL[r.category] || r.category, volume: 0, cost: null };
    c.volume += r.volume; if (r.cost != null) c.cost = (c.cost || 0) + Number(r.cost);
    return a;
  }, {}));
  const previous = t.previous?.[s.currency];
  return (
    <Card className="space-y-3" data-tenant={t.slug}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h3 className="font-semibold">{t.name}</h3><p className="text-xs text-muted">{t.phone || 'Sem número oficial'} · {t.synced_at ? `consultado na Meta em ${dateTime(t.synced_at, 'America/Sao_Paulo')}` : 'aguardando a primeira consulta à Meta'}</p></div>
        {!t.channel_active && <Badge>Canal desligado</Badge>}
      </div>
      {t.error && <Alert tone="warning">A última consulta à Meta falhou: {t.error}{t.synced_at ? ' Os valores abaixo são da consulta anterior.' : ''}</Alert>}
      <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
        <div><dt className="text-muted">Custo no mês</dt><dd className="text-lg font-semibold tabular-nums">{t.synced_at ? money(s.cost, s.currency) : '—'}</dd></div>
        <div><dt className="text-muted">{current ? 'Previsão do mês' : 'Média por mensagem'}</dt><dd className="text-lg font-semibold tabular-nums">{current ? money(s.forecast, s.currency) : money(s.average, s.currency, 4)}</dd></div>
        <div><dt className="text-muted">Mês anterior</dt><dd className="text-lg font-semibold tabular-nums">{money(previous, s.currency)}</dd></div>
        <div><dt className="text-muted">Cobradas / grátis</dt><dd className="text-lg font-semibold tabular-nums">{t.synced_at ? `${int(s.charged)} / ${int(s.free)}` : '—'}</dd></div>
      </dl>
      <div className="text-sm"><p className="text-muted">Franquia de avisos do plano</p><Quota used={t.quota_used} limit={t.quota_limit} /></div>
      <details className="text-sm">
        <summary className="min-h-[44px] cursor-pointer py-3 font-medium">Ver onde está o gasto</summary>
        <div className="space-y-4">
          <DailyBars days={s.days} currency={s.currency} />
          {events.length > 0 && <div className="overflow-x-auto"><table className="w-full">
            <caption className="pb-1 text-left text-xs text-muted">Por tipo de aviso. A Meta não separa o valor por tipo: o custo é proporcional à quantidade entregue.</caption>
            <thead><tr className="text-left text-muted"><th className="py-2 pr-3">Aviso</th><th className="pr-3 text-right">Entregues</th><th className="pr-3 text-right">Falhas</th><th className="text-right">Custo aprox.</th></tr></thead>
            <tbody>{events.map((e) => <tr key={e.event} className="border-t border-line"><td className="py-2 pr-3">{e.label}</td><td className="pr-3 text-right tabular-nums">{int(e.delivered)} ({Math.round(e.share * 100)}%)</td><td className="pr-3 text-right tabular-nums">{int(e.failed)}</td><td className="text-right tabular-nums">{money(e.cost, s.currency)}</td></tr>)}</tbody>
          </table></div>}
          {categories.length > 0 && <div className="overflow-x-auto"><table className="w-full">
            <caption className="pb-1 text-left text-xs text-muted">Por categoria de cobrança da Meta.</caption>
            <thead><tr className="text-left text-muted"><th className="py-2 pr-3">Categoria</th><th className="pr-3 text-right">Mensagens</th><th className="text-right">Custo</th></tr></thead>
            <tbody>{categories.map((c) => <tr key={c.name} className="border-t border-line"><td className="py-2 pr-3">{c.name}</td><td className="pr-3 text-right tabular-nums">{int(c.volume)}</td><td className="text-right tabular-nums">{money(c.cost, s.currency)}</td></tr>)}</tbody>
          </table></div>}
        </div>
      </details>
    </Card>
  );
}

/** Admin Master › Custos › WhatsApp oficial. Só leitura (permissão "costs"); a consulta à Meta é feita pelo servidor. */
export default function MetaCostsPanel() {
  const months = useMemo(() => lastMonths(12), []);
  const [month, setMonth] = useState(months[0]);
  const [data, setData] = useState<MetaCosts | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    let live = true; setData(null); setError('');
    rpc<MetaCosts>('platform_meta_costs', { p_month: month }).then((d) => {
      if (!d || !Array.isArray(d.tenants)) throw new Error('Resposta de custos inválida.');
      if (live) setData(d);
    }).catch((e) => { if (live) setError(friendly(e)); });
    return () => { live = false; };
  }, [month]);
  useEffect(load, [load]);

  const current = !!data && data.today.slice(0, 7) === data.month.slice(0, 7);
  const list = data ? data.tenants.map((t) => ({ t, s: summarize(t.rows, data.month, data.today) })).sort((a, b) => (b.s.cost || 0) - (a.s.cost || 0)) : [];
  const known = list.filter(({ t }) => t.synced_at);
  const total = addByCurrency(known.map(({ s }) => ({ currency: s.currency, value: s.cost })));
  const forecast = addByCurrency(known.map(({ s }) => ({ currency: s.currency, value: s.forecast })));
  const charged = known.reduce((a, { s }) => a + s.charged, 0), codes = Object.keys(total);
  const exportCsv = () => data && download(`custo-meta-${data.month.slice(0, 7)}.csv`, toCsv(list.map(({ t, s }) => ({ name: t.name, currency: s.currency,
    cost: s.cost == null || !t.synced_at ? '' : s.cost.toFixed(2).replace('.', ','), forecast: s.forecast == null ? '' : s.forecast.toFixed(2).replace('.', ','), charged: s.charged, free: s.free, quota_used: t.quota_used, quota_limit: t.quota_limit ?? '' })),
  [['name', 'Condomínio'], ['currency', 'Moeda'], ['cost', 'Custo no mês'], ['forecast', 'Previsão'], ['charged', 'Cobradas'], ['free', 'Grátis'], ['quota_used', 'Franquia usada'], ['quota_limit', 'Franquia']]));

  return (
    <section className="space-y-3" data-tour="platform-meta-costs" aria-label="Custo do WhatsApp oficial">
      <Card className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="font-semibold">WhatsApp oficial: gasto com a Meta</h2><p className="text-sm text-muted">Valor informado pela Meta para cada condomínio, atualizado de hora em hora.</p></div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Mês"><Select value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</Select></Field>
            <Button variant="secondary" disabled={!list.length} onClick={exportCsv}>Exportar CSV</Button>
          </div>
        </div>
        {error ? <div className="space-y-2"><Alert tone="danger">{error}</Alert><Button variant="secondary" onClick={load}>Tentar novamente</Button></div> : !data ? <Spinner /> : <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="Custo no mês" value={moneyMap(total)} />
            <Stat label="Previsão do mês" value={current ? moneyMap(forecast) : '—'} note={current ? 'Média dos últimos 7 dias' : 'Mês encerrado'} />
            <Stat label="Mensagens cobradas" value={int(charged)} />
            <Stat label="Média por mensagem" value={codes.length === 1 && charged ? money(total[codes[0]] / charged, codes[0], 4) : '—'} />
          </div>
          <p className="text-xs text-muted">Valor aproximado, sem impostos; a fatura da Meta é a referência final.{data.without_channel > 0 && ` ${int(data.without_channel)} condomínio(s) sem canal oficial não geram este custo.`}</p>
        </>}
      </Card>
      {data && (list.length ? list.map(({ t, s }) => <TenantCard key={t.id} t={t} s={s} current={current} />) : <Card>Nenhum condomínio com WhatsApp oficial neste mês.</Card>)}
    </section>
  );
}
