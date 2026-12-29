import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Ban, CalendarDays, ClipboardCheck, Clock3, DoorOpen, FileWarning, MailWarning, Package, PackageCheck, PackageOpen, PackagePlus, Tablet, TriangleAlert, UserCheck, UserRoundSearch, Warehouse } from 'lucide-react';
import { rpc } from '../../lib/api';
import { useRealtime, useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { navigate, onLink, query, useQuery } from '../../lib/router';
import { dateTime } from '../../lib/format';
import { Alert, Button, Card, Empty, Spinner } from '../../components/ui';
import { Analysis } from './PainelAnalise';
import { insightClick, type InsightRequest } from '../../components/insight/open';
import { lateList } from '../../components/insight/logic';
import { HeadSlot, PushSlot } from './atlantico/context';

const n = (v: unknown) => Number(v || 0).toLocaleString('pt-BR');

type Detail = Pick<InsightRequest, 'card' | 'args' | 'hrefLabel'> & { icon?: React.ElementType };
/** Clique abre o detalhe; o endereço de sempre continua no cartão e dentro do pop-up. */
const detail = (d: Detail | undefined, x: Omit<InsightRequest, 'from'>) => (e: React.MouseEvent<HTMLElement>) => { if (!d || !insightClick({ ...x, ...d })(e)) onLink(e as React.MouseEvent<HTMLAnchorElement>); };

function Kpi({ label, value, hint, href, tone, open }: { label: string; value: React.ReactNode; hint?: React.ReactNode; href?: string; tone?: 'warning' | 'danger'; open?: Detail }) {
  const body = (
    <>
      <p className="text-xs text-muted">{label}</p>
      <p className={`text-3xl font-semibold mt-1 tabular-nums ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : ''}`}>{value}</p>
      {hint && <p className="text-xs text-muted mt-1">{hint}</p>}
    </>
  );
  return href
    ? <a href={href} onClick={detail(open, { title: label, value, tone: tone || 'neutral', href })} data-insight={open?.card} aria-haspopup={open ? 'dialog' : undefined} className="block rounded-2xl border border-line bg-surface p-4 hover:bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent">{body}</a>
    : <Card>{body}</Card>;
}

/** Indicador da operação: rótulo, valor e observação do servidor, com ícone decorativo. */
function Indicator({ label, value, hint, href, tone, icon: Icon, open }: { label: string; value: React.ReactNode; hint: React.ReactNode; href: string; tone: 'action' | 'warning' | 'neutral'; icon: React.ElementType; open: Detail }) {
  return (
    <a href={href} onClick={detail(open, { title: label, value, tone, icon: Icon, href })} data-insight={open.card} aria-haspopup="dialog" className="at-kpi" data-tone={tone}>
      <span className="at-chip" aria-hidden><Icon /></span>
      <p className="at-kpi-label">{label}</p>
      <p className="at-kpi-value">{value}</p>
      <p className="at-kpi-hint">{hint}</p>
    </a>
  );
}

/** Portaria (últimos 30 dias): só números, sem dados pessoais. Aparece com o módulo Visitantes contratado. */
function ConciergeKpis() {
  const t = useTenant();
  const base = `/c/${t.tenant.slug}`;
  const [k, setK] = useState<any>(null);
  useEffect(() => { rpc('concierge_kpis', { p_tenant: t.tenant.id, p_days: 30 }).then(setK).catch(() => setK(null)); }, [t.tenant.id]);
  if (!k) return null;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-tour="painel-portaria">
      <Kpi label="Visitas (30 dias)" value={n(k.visits)} hint={`${n(k.by_method?.qr)} por convite · ${n(k.by_method?.manual)} sem convite`} href={`${base}/visitantes?aba=historico`} open={{ card: 'visits', icon: UserCheck }} />
      <Kpi label="Entradas negadas" value={n(k.denied)} tone={k.denied ? 'warning' : undefined} hint="pessoas bloqueadas" href={`${base}/visitantes?aba=historico`} open={{ card: 'denied', icon: Ban }} />
      <Kpi label="Convites criados" value={n(k.passes_created)} hint={k.avg_stay_minutes ? `permanência média ${n(k.avg_stay_minutes)} min` : 'últimos 30 dias'} href={`${base}/visitantes?aba=convites`} open={{ card: 'passes', icon: CalendarDays }} />
      {k.open_incidents !== null && <Kpi label="Ocorrências abertas" value={n(k.open_incidents)} tone={k.open_incidents ? 'danger' : undefined} href={`${base}/visitantes?aba=ocorrencias`} open={{ card: 'incidents', icon: TriangleAlert }} />}
    </div>
  );
}

export function PainelPage() {
  const [tab, setTab] = useState<'operacao' | 'analise'>(() => {
    const q = query('aba'); if (q === 'analise' || q === 'operacao') return q;
    try { return (localStorage.getItem('pp_dash_tab') as any) || 'operacao'; } catch { return 'operacao'; }
  });
  const asked = useQuery('aba');
  useEffect(() => { if (asked === 'analise' || asked === 'operacao') setTab(asked); }, [asked]);
  const pick = (v: 'operacao' | 'analise') => { setTab(v); try { localStorage.setItem('pp_dash_tab', v); } catch { /* ok */ } };
  return (
    <div className="space-y-4">
      <HeadSlot>
        <div className="dk-head"><div className="dk-head-text"><h1>Visão geral</h1></div><div className="dk-head-actions">
        <div role="tablist" aria-label="Visões do painel" className="dk-seg" data-tour="painel-abas">
          {(['operacao', 'analise'] as const).map((v) => (
            <button key={v} role="tab" aria-selected={tab === v} onClick={() => pick(v)}>{v === 'operacao' ? 'Operação' : 'Análise'}</button>
          ))}
        </div></div></div>
      </HeadSlot>
      {tab === 'operacao' ? <Operation /> : <Analysis />}
    </div>
  );
}

function Operation() {
  const t = useTenant();
  const base = `/c/${t.tenant.slug}`;
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [flags, setFlags] = useState<{ rejected_at: string | null; unidentified_reason: string | null }[]>([]);
  const seq = useRef(0);
  const hasData = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(() => {
    const cur = ++seq.current;
    return Promise.all([
      rpc('dashboard_operation', { p_tenant: t.tenant.id }),
      rpc<any[]>('staff_package_flags', { p_tenant: t.tenant.id }).catch(() => []),
    ]).then(([x, f]) => {
      if (seq.current !== cur) return;
      hasData.current = true; setD(x); setFlags(f); setError(null);
    }).catch((e) => { if (seq.current === cur && !hasData.current) setError(e.message); });
  }, [t.tenant.id]);
  // Agrupa rajadas de eventos (ex.: recebimento em lote) em uma única atualização.
  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void load(); }, 400);
  }, [load]);
  useEffect(() => {
    hasData.current = false; void load();
    return () => { seq.current++; if (timer.current) clearTimeout(timer.current); };
  }, [load]);
  useRealtime('packages', t.tenant.id, schedule);
  useRefreshWhileVisible(load, 60000);
  if (error) return <Alert tone="danger">{error} <button className="underline" onClick={load}>Tentar novamente</button></Alert>;
  if (!d) return <Spinner />;
  const a = d.attention;
  const occ = d.occupancy;
  const pct = occ.capacity ? Math.round((occ.used / occ.capacity) * 100) : null;
  const rejected = flags.filter((f) => f.rejected_at).length;
  const unidentified = flags.filter((f) => f.unidentified_reason && !f.rejected_at).length;
  // Prioridade: ação que bloqueia pessoas > risco físico > comunicação > administrativo.
  const items: [number, string, string, string, React.ElementType, string, string, object?][] = ([
    [rejected, 'Encomendas recusadas pelo morador — devolver', 'Ver na portaria', `${base}/portaria?aba=buscar`, Ban, 'danger', 'rejected'],
    [t.can('approve') ? unidentified : 0, 'Encomendas com morador não identificado', 'Destinar', `${base}/pessoas?aba=nao-identificado`, UserRoundSearch, 'warning', 'unidentified'],
    [a.access_requests, 'Solicitações de cadastro aguardando aprovação', 'Revisar', `${base}/pessoas?aba=solicitacoes`, UserCheck, 'warning', 'access_requests'],
    [a.stale_packages, `Encomendas aguardando há ${d.stale_hours} h ou mais`, 'Ver lista', `${base}/${lateList(d.stale_hours, d.as_of)}`, Clock3, 'warning', 'stale', { hours: d.stale_hours }],
    [a.near_capacity, 'Locais de guarda com 85% ou mais de ocupação', 'Ver locais', `${base}/configuracoes?m=operacao`, Warehouse, 'warning', 'occupancy'],
    [a.notification_failures, 'Avisos com falha final (WhatsApp, e-mail ou push)', 'Diagnóstico', `${base}/configuracoes?m=integracoes`, MailWarning, 'danger', 'notification_failures'],
    [a.receipt_failures, 'Comprovantes em PDF com falha', 'Diagnóstico', `${base}/configuracoes?m=integracoes`, FileWarning, 'danger', 'receipt_failures'],
    [a.preregistered, 'Pré-registros antigos do totem a conferir', 'Conferir', `${base}/portaria`, ClipboardCheck, 'warning', 'preregistered'],
  ] as [number, string, string, string, React.ElementType, string, string, object?][]).filter(([c]) => c > 0);
  const pend = items.reduce((s, [c]) => s + c, 0);
  return (
    <div className="at-overview">
      <section className="at-hero" data-tour="painel-atencao" aria-label="Precisa de atenção">
        <div className="at-hero-total">
          <h2><TriangleAlert aria-hidden />Precisa de atenção</h2>
          <p className="at-hero-number">{n(pend)}</p>
          <p className="at-hero-label">Pendências que exigem ação<span>{pend ? `${items.length} tipo(s)` : 'nada pendente'}</span></p>
        </div>
        {items.length === 0 ? <p className="at-hero-empty">Nada pendente agora.</p> : (
          <ul>
            {items.map(([c, label, cta, href, Icon, tone, card, args]) => {
              const [text, extra] = label.split(/ (?=\()/);
              return (
                <li key={label} data-tone={tone} data-first={label.startsWith('Encomendas recusadas') || undefined}>
                  <span className="at-hero-icon" aria-hidden><Icon /></span>
                  <strong>{n(c)}</strong>
                  <button type="button" className="at-hero-text in-open" aria-haspopup="dialog" data-insight-row={card} onClick={insightClick({ card, args: args as Record<string, unknown>, title: text, value: n(c), tone: tone as 'warning' | 'danger', icon: Icon, href, hrefLabel: cta })}>{text}{extra && <small> {extra}</small>}</button>
                  <a href={href} onClick={onLink}>{cta}<ArrowUpRight aria-hidden /></a>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="at-grid">
        <div className="at-primary">
          <div className="at-kpis" data-tour="painel-kpis">
            <Indicator icon={Package} tone="action" label="Aguardando retirada agora" value={n(d.waiting_now)} hint={d.unstored_now ? `${d.unstored_now} sem local de guarda` : 'na portaria'} href={`${base}/relatorios?status=PENDENTES`} open={{ card: 'waiting' }} />
            <Indicator icon={Clock3} tone={d.stale_now ? 'warning' : 'neutral'} label={`Há ${d.stale_hours} h ou mais`} value={n(d.stale_now)} hint="aguardando retirada" href={`${base}/${lateList(d.stale_hours, d.as_of)}`} open={{ card: 'stale', args: { hours: d.stale_hours } }} />
            <Indicator icon={Warehouse} tone="neutral" label="Ocupação dos locais" value={pct === null ? '—' : `${pct}%`} hint={occ.capacity ? `${n(occ.used)} de ${n(occ.capacity)} vagas` : 'Capacidade não definida'} href={`${base}/configuracoes?m=operacao`} open={{ card: 'occupancy', hrefLabel: 'Ajustar locais' }} />
          </div>
          {t.hasModule('visitors') && <div className="at-visitors"><ConciergeKpis /></div>}
          <Card className="at-activity">
            <div className="at-card-head"><h2>Atividade recente</h2><a href={`${base}/relatorios`} onClick={onLink}>Histórico completo<ArrowRight aria-hidden /></a></div>
            {d.recent.length === 0 ? <p className="text-sm text-muted">Nenhuma movimentação ainda.</p> : <>
              <p className="at-columns" aria-hidden><span>Movimento</span><span>Unidade</span><span>Origem</span><span>Data e hora</span></p>
              <ul>
                {d.recent.map((r: any) => (
                  <li key={r.id + r.kind} data-kind={r.kind}>
                    <span className="at-move"><span className="at-chip" aria-hidden>{r.kind === 'picked' ? <ArrowUpRight /> : <PackageOpen />}</span>{r.kind === 'picked' ? 'Retirada' : 'Recebida'}</span>
                    <span className="at-dot"> · </span><button type="button" className="at-unit in-open" aria-haspopup="dialog" aria-label={`Ver detalhes da movimentação de ${r.unit || 'unidade não informada'}`} onClick={insightClick({ card: 'today', title: 'Movimento de hoje', value: n(d.received_today + d.picked_today), tone: 'action', icon: CalendarDays, href: `${base}/relatorios`, item: { id: r.id, unit: r.unit, carrier: r.carrier, at: r.at } })}>{r.unit || '—'}</button><span className="at-dot"> · </span><span className="at-from">{r.carrier}</span>
                    <span className="at-when">{dateTime(r.at, t.tenant.timezone)}</span>
                  </li>
                ))}
              </ul>
            </>}
          </Card>
        </div>

        <div className="at-secondary">
          <Card className="at-today">
            <h2><CalendarDays aria-hidden /><button type="button" className="in-open" aria-haspopup="dialog" data-insight-row="today" onClick={insightClick({ card: 'today', title: 'Movimento de hoje', value: n(d.received_today + d.picked_today), tone: 'action', icon: CalendarDays, href: `${base}/relatorios` })}>Hoje</button></h2>
            <dl><div><dt>Recebidas</dt><dd>{n(d.received_today)}</dd></div><div><dt>Retiradas</dt><dd>{n(d.picked_today)}</dd></div></dl>
            <div className="at-today-actions">
              {t.isStaff && <Button onClick={() => navigate(`${base}/portaria?aba=receber`)}><PackagePlus className="w-4 h-4" aria-hidden /> Receber</Button>}
              {t.isStaff && <Button variant="secondary" onClick={() => navigate(`${base}/portaria?aba=entregar`)}><PackageCheck className="w-4 h-4" aria-hidden /> Entregar</Button>}
              {t.isStaff && t.hasModule('visitors') && <Button variant="secondary" onClick={() => navigate(`${base}/visitantes`)}><DoorOpen className="w-4 h-4" aria-hidden /> Abrir atendimento</Button>}
              {t.can('approve') && a.access_requests > 0 && <Button variant="secondary" onClick={() => navigate(`${base}/pessoas?aba=solicitacoes`)}><UserCheck className="w-4 h-4" aria-hidden /> Aprovar cadastros</Button>}
              {t.isStaff && <Button variant="ghost" className="at-totem" onClick={() => navigate(`${base}/totem-equipe`)}><Tablet className="w-4 h-4" aria-hidden /> Abrir totem</Button>}
            </div>
          </Card>
          <Card className="at-places" data-tour="painel-ocupacao">
            <h2>Ocupação por local</h2>
            {t.link.role === 'admin' && t.hasModule('capacity_forecast') && <a className="underline text-sm font-semibold inline-flex items-center min-h-11" href={`${base}/areas?a=previsao-lotacao`} onClick={onLink}>Ver previsão dos próximos dias</a>}
            {d.locations.length === 0 ? <div className="at-places-empty"><Warehouse aria-hidden /><Empty title="Nenhum local de guarda">Cadastre estantes em Configurações › Operação e armazenamento.</Empty></div> : (
              <ul>
                {d.locations.slice(0, 10).map((o: any) => {
                  const p = Math.round((o.used / o.capacity) * 100);
                  return (
                    <li key={o.id}>
                      <div className="flex justify-between text-sm gap-2"><button type="button" className="in-open min-w-0 break-words" aria-haspopup="dialog" data-insight-row="location" onClick={insightClick({ card: 'location', args: { id: o.id }, title: `Local ${[o.rack, o.shelf].filter(Boolean).join(' › ') || o.code}`, value: `${o.used}/${o.capacity}`, tone: p >= 85 ? 'danger' : 'neutral', icon: Warehouse, href: `${base}/configuracoes?m=operacao`, hrefLabel: 'Ajustar locais' })}>{[o.rack, o.shelf].filter(Boolean).join(' › ') || o.code}{o.is_contingency ? ' (contingência)' : ''}</button><span className="tabular-nums shrink-0">{o.used}/{o.capacity}</span></div>
                      <div className="h-2 rounded-full bg-surface-2 overflow-hidden" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={`Ocupação ${o.code}: ${p}%`}>
                        <div className={`h-full ${p >= 100 ? 'bg-danger' : p >= 85 ? 'bg-warning' : 'bg-secondary'}`} style={{ width: `${Math.min(p, 100)}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <PushSlot />
        </div>
      </div>
      <p className="at-footnote"><Clock3 aria-hidden /><span>Valores calculados no servidor, no fuso {d.timezone}. Atualizado em {dateTime(d.as_of, t.tenant.timezone)}.</span></p>
    </div>
  );
}
