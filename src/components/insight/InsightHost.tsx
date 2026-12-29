/** Pop-up de detalhe dos cartões do síndico: origem do número, causa, casos, movimento e decisão sugerida. Só leitura. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, CircleCheck, Lightbulb, SearchCheck, TriangleAlert } from 'lucide-react';
import { rpc } from '../../lib/api';
import { dateTime, STATUS_LABEL, unitName } from '../../lib/format';
import { navigate, usePath } from '../../lib/router';
import { useTenant } from '../../lib/tenant';
import { Alert, Badge, Button, Modal } from '../ui';
import { type Decision, decide, eventText, groupName, type InsightData, type InsightItem, OLDEST, RULE, tone, waited, word } from './logic';
import { type InsightRequest, setInsightHost } from './open';
import './insight.css';

const n = (v: unknown) => Number(v || 0).toLocaleString('pt-BR');
const LEAVE = 170;
const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** O pop-up nasce no cartão tocado: desloca e cresce a partir do centro dele. Nada de medir a tela depois de pintar. */
function origin(from?: DOMRect | null): React.CSSProperties {
  if (!from || !from.width) return {};
  const x = from.left + from.width / 2 - innerWidth / 2, y = from.top + from.height / 2 - innerHeight / 2, far = (v: number, max: number) => Math.round(Math.max(-max, Math.min(max, v * 0.42)));
  return { '--in-x': `${far(x, 260)}px`, '--in-y': `${far(y, 200)}px` } as React.CSSProperties;
}
type Pack = { as_of: string; facts: Record<string, any>; history: { at: string; what: string; who: string | null; n?: number | null; state?: string | null }[] };

export function InsightHost() {
  const t = useTenant(), path = usePath(), [req, setReq] = useState<InsightRequest | null>(null), [leaving, setLeaving] = useState(false), timer = useRef<ReturnType<typeof setTimeout> | null>(null), at = useRef(path);
  useEffect(() => { setInsightHost((r) => { if (timer.current) clearTimeout(timer.current); setLeaving(false); setReq(r); }); return () => { setInsightHost(null); if (timer.current) clearTimeout(timer.current); }; }, []);
  // Outra tela ou outro condomínio: o detalhe da anterior não fica por cima.
  useEffect(() => { if (at.current !== path) { at.current = path; setReq(null); } }, [path]);
  useEffect(() => { setReq(null); }, [t.tenant.id]);
  const close = useCallback((then?: () => void) => {
    const end = () => { setReq(null); setLeaving(false); then?.(); };
    if (calm()) return end();
    setLeaving(true); timer.current = setTimeout(end, LEAVE);
  }, []);
  return req ? <Dialog key={`${req.card || req.record?.area || ''}:${req.title}:${JSON.stringify(req.args || req.record?.id || req.item?.id || '')}`} req={req} leaving={leaving} close={close} /> : null;
}

function Dialog({ req, leaving, close }: { req: InsightRequest; leaving: boolean; close: (then?: () => void) => void }) {
  const t = useTenant(), tenant = t.tenant.id, tz = t.tenant.timezone, base = `/c/${t.tenant.slug}/`, gen = useRef(0);
  const [data, setData] = useState<InsightData | null>(req.local || null), [error, setError] = useState(''), [open, setOpen] = useState<InsightItem | null>(req.item || null), [pack, setPack] = useState<Pack | null>(null), [trail, setTrail] = useState<Pack['history'] | null>(null);
  const style = useMemo(() => origin(req.from), [req.from]), key = JSON.stringify(req.args || {});
  const load = useCallback(async () => {
    if (!req.card) return; const g = ++gen.current; setError('');
    try { const d = await rpc<InsightData>('painel_detalhe', { p_tenant: tenant, p_card: req.card, p_args: JSON.parse(key) }); if (g === gen.current) setData({ ...d, ...req.extra, facts: { ...d.facts, ...req.extra?.facts } }); } catch (e: any) { if (g === gen.current) setError(e.message || 'Não foi possível abrir o detalhe.'); }
  }, [tenant, req.card, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); return () => { gen.current++; }; }, [load]);
  useEffect(() => { if (!req.record?.id) return; let on = true; rpc<Pack>('painel_registro', { p_tenant: tenant, p_area: req.record.area, p_id: req.record.id }).then((r) => on && setTrail(r.history)).catch(() => on && setTrail([])); return () => { on = false; }; }, [tenant, req.record?.area, req.record?.id]);
  const turn = useRef(0);
  const show = async (i: InsightItem) => { setOpen(i); setPack(null); setError(''); const g = ++turn.current; try { const p = await rpc<Pack>('painel_detalhe', { p_tenant: tenant, p_card: 'package', p_args: { id: i.id } }); if (g === turn.current) setPack(p); } catch (e: any) { if (g === turn.current) setError(e.message); } };
  useEffect(() => { if (req.item) void show(req.item); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (to: string) => close(() => navigate(to.startsWith('/') ? to : base + to));
  const plan = req.note ? req.note.plan : data && !req.record ? decide(data) : null, Icon = req.icon || SearchCheck, rule = [RULE[req.card || ''], req.local?.rule || req.extra?.rule].filter(Boolean).join(' ');
  // Um valor só não precisa de gráfico: vira uma linha de texto. A causa sempre aparece.
  const filled = (data?.groups || []).filter((g) => g.rows.length), spread = filled.filter((g) => g.key === 'cause' || g.rows.length > 1), single = filled.filter((g) => !spread.includes(g));
  const drill = ['waiting', 'stale', 'rejected', 'unidentified', 'preregistered', 'location', 'today', 'a_received', 'a_rate', 'a_delivered', 'a_time', 'a_48h'].includes(req.card || '');
  const head = <div className="in-head" data-tone={req.tone || 'neutral'}>
    <span className="in-icon" aria-hidden><Icon strokeWidth={1.8} /></span>
    <div className="in-title"><p>{open ? 'Encomenda' : req.record ? 'Detalhe do registro' : 'Detalhe do indicador'}</p><h2>{open ? open.unit || 'Unidade não informada' : req.title}</h2></div>
    {!open && req.value != null && <p className="in-value" data-long={(typeof req.value === 'string' ? req.value : '').length > 9 || typeof req.value === 'object' || undefined} aria-label={`Valor no cartão: ${typeof req.value === 'string' || typeof req.value === 'number' ? req.value : ''}`}>{req.value}</p>}
  </div>;
  const footer = <>{open ? <Button variant="secondary" onClick={() => { turn.current++; setOpen(null); setPack(null); setError(''); }}><ArrowLeft className="w-4 h-4" aria-hidden /> Voltar ao indicador</Button> : <Button variant="secondary" onClick={() => close()}>Fechar</Button>}
    {!open && req.href && <Button onClick={() => go(req.href!)}>{req.hrefLabel || 'Abrir a lista completa'} <ArrowRight className="w-4 h-4" aria-hidden /></Button>}</>;
  return (
    <Modal title={open ? `Encomenda de ${open.unit || 'unidade não informada'}` : req.title} step={open ? 'encomenda' : 'indicador'} head={head} look="insight" style={style} leaving={leaving} wide onClose={() => close()} footer={footer}>
      <div className="in-body" key={open?.id || 'geral'}>
        {error && <Alert tone="danger">{error} <button className="underline min-h-11" onClick={() => (open ? void show(open) : void load())}>Tentar novamente</button></Alert>}
        {open ? <PackageView pack={pack} failed={!!error} tz={tz} /> : req.record ? <RecordView req={req} trail={trail} tz={tz} close={close} /> : req.note ? <NoteView req={req} plan={plan} go={go} /> : !data ? !error && <Waiting /> : <>
          {plan && <Plan plan={plan} go={go} />}
          {spread.length > 0 && <div className="in-groups">{spread.map((g) => <Bars key={g.key} name={groupName(data.card, g.key)} label={(k) => (g.key === 'block' ? unitName(k, null, t.unitLabels) : word(k))} rows={g.rows} total={Math.max(1, g.rows.reduce((s, r) => s + r.n, 0))} main={g.key === 'cause'} />)}</div>}
          {single.length > 0 && <Facts rows={single.map((g) => [groupName(data.card, g.key), g.key === 'block' ? unitName(g.rows[0].k, null, t.unitLabels) : word(g.rows[0].k)])} />}
          {!!data.trend?.length && <Trend d={data} />}
          {data.items.length > 0 && <section className="in-block" aria-label="Casos"><div className="in-block-head"><h3>{data.card === 'occupancy' ? 'Locais, do mais cheio ao mais vazio' : drill || ['access_requests', 'incidents'].includes(data.card) ? 'Casos que pesam mais' : 'Mais recentes'}</h3><span>{n(Math.min(data.items.length, 12))} de {n(data.card === 'occupancy' ? data.items.length : data.total)}</span></div>
            <ul className="in-list">{data.items.map((i, k) => <li key={`${i.id}:${i.cause}:${k}`}><Item i={i} d={data} onOpen={drill ? () => void show(i) : undefined} /></li>)}</ul></section>}
          <p className="in-foot">{rule && <><strong>Como é calculado:</strong> {rule} </>}Conferido em {dateTime(data.as_of, tz)}.{data.partial && ` Volume alto: causas calculadas sobre os 5.000 casos ${OLDEST.includes(data.card) ? 'mais antigos' : 'mais recentes'}.`}</p>
        </>}
      </div>
    </Modal>
  );
}

function Plan({ plan, go }: { plan: Decision; go: (to: string) => void }) {
  return <section className="in-plan" data-tone={plan.tone} aria-label="Decisão sugerida">
    <span className="in-plan-icon" aria-hidden>{plan.tone === 'success' ? <CircleCheck /> : plan.tone === 'danger' ? <TriangleAlert /> : <Lightbulb />}</span>
    <div><p className="in-kicker">Decisão sugerida</p><h3>{plan.title}</h3><p>{plan.why}</p>
      {plan.steps.length > 0 && <div className="in-steps">{plan.steps.map((s, i) => <Button key={s.label} variant={i ? 'secondary' : 'primary'} onClick={() => go(s.to)}>{s.label}</Button>)}</div>}</div>
  </section>;
}

/** Indicador de uma área: o que fazer, o que está em volta e como o número é formado. */
function NoteView({ req, plan, go }: { req: InsightRequest; plan?: Decision | null; go: (to: string) => void }) {
  const x = req.note!;
  return <>
    {plan && <Plan plan={plan} go={go} />}
    {!!x.facts?.length && <section className="in-block" aria-label="No mesmo quadro"><h3>No mesmo quadro</h3><Facts rows={x.facts} /></section>}
    {x.more && <section className="in-block" aria-label="Detalhe"><h3>Detalhe</h3>{x.more}</section>}
    {!!x.lines?.rows.length && <section className="in-block" aria-label={x.lines.title}><div className="in-block-head"><h3>{x.lines.title}</h3><span>{n(Math.min(x.lines.rows.length, 12))} de {n(x.lines.rows.length)}</span></div>
      <ul className="in-list">{x.lines.rows.slice(0, 12).map((r, i) => <li key={i}><div className="in-item"><span className="in-item-text"><strong>{r.title}</strong>{r.sub && <small>{r.sub}</small>}</span>{r.tag && <span className="in-item-side"><Badge tone={(r.tag[1] || 'neutral') as any}>{r.tag[0]}</Badge></span>}</div></li>)}</ul></section>}
    {x.calc && <p className="in-foot"><strong>Como é calculado:</strong> {x.calc}</p>}
  </>;
}

const Waiting = () => <div role="status" aria-label="Buscando o detalhe" className="in-wait"><span /><span /><span /></div>;

function Bars({ name, label, rows, total, main }: { name: string; label: (k: string) => string; rows: { k: string; n: number }[]; total: number; main?: boolean }) {
  return <section className="in-block" data-main={main || undefined} aria-label={name}><h3>{name}</h3><ul className="in-bars">{rows.map((r) => <li key={r.k} data-tone={tone(r.k)}><span className="in-bar-name">{label(r.k)}</span><strong>{n(r.n)}</strong><span className="in-bar" aria-hidden><i style={{ width: `${Math.max(3, (r.n / total) * 100)}%` }} /></span></li>)}</ul></section>;
}

function Trend({ d }: { d: InsightData }) {
  const list = d.trend!, two = list.some((x) => x.b != null), max = Math.max(1, ...list.map((x) => Math.max(x.a, x.b || 0))), [a, b] = d.trendNames || (d.card === 'visits' ? ['Entradas'] : d.card === 'denied' ? ['Tentativas'] : ['Recebidas', 'Retiradas']);
  const sa = list.reduce((s, x) => s + x.a, 0), sb = list.reduce((s, x) => s + (x.b || 0), 0), day = (s: string) => s.slice(8, 10) + '/' + s.slice(5, 7);
  return <section className="in-block" aria-label="Movimento"><div className="in-block-head"><h3>{d.trendTitle || `Últimos ${list.length} dias`}</h3><span className="in-legend"><i data-k="a" aria-hidden />{a} {n(sa)}{two && <><i data-k="b" aria-hidden />{b} {n(sb)}</>}</span></div>
    <div className="in-chart" role="img" aria-label={`${a}: ${n(sa)}${two ? `. ${b}: ${n(sb)}` : ''} em ${list.length} dias.`}>{list.map((x, i) => <span key={x.d} title={`${day(x.d)}: ${x.a} ${a.toLowerCase()}${two ? `, ${x.b} ${b!.toLowerCase()}` : ''}`}><span className="in-cols"><i data-k="a" style={{ height: `${(x.a / max) * 100}%` }} />{two && <i data-k="b" style={{ height: `${((x.b || 0) / max) * 100}%` }} />}</span><small>{i % 3 === 1 || list.length < 8 ? day(x.d) : ''}</small></span>)}</div>
    {two && !d.trendNames && sa !== sb && <p className="in-note">{sa > sb ? `Entraram ${n(sa - sb)} a mais do que saíram: o estoque cresceu.` : `Saíram ${n(sb - sa)} a mais do que entraram: o estoque diminuiu.`}</p>}</section>;
}

function Item({ i, d, onOpen }: { i: InsightItem; d: InsightData; onOpen?: () => void }) {
  const place = i.capacity != null, title = place ? i.place : d.card === 'access_requests' || ['visits', 'denied', 'inside', 'passes', 'incidents', 'notification_failures', 'receipt_failures'].includes(d.card) ? i.who || i.unit : i.unit || 'Unidade não informada';
  const sub = place ? [`${n(i.used)} de ${n(i.capacity)} vagas`, i.old ? `${n(i.old)} há 72 h ou mais` : ''] : [title === i.unit ? i.who : i.unit, i.carrier, i.place, i.channel && word(i.channel), i.kind && word(i.kind), i.note, i.last && `avisada ${waited(i.last, d.as_of)}`];
  const body = <><span className="in-item-text"><strong>{title}</strong><small>{sub.filter(Boolean).join(' · ')}</small></span><span className="in-item-side">{i.cause && <Badge tone={tone(i.cause)}>{word(i.cause)}</Badge>}{!place && i.at && <small>{waited(i.at, d.as_of)}</small>}</span></>;
  return onOpen ? <button type="button" className="in-item" onClick={onOpen} aria-label={`Ver a história da encomenda de ${title}`}>{body}<ChevronRight aria-hidden /></button> : <div className="in-item">{body}</div>;
}

function Story({ list, tz }: { list: Pack['history']; tz: string }) {
  return <ol className="in-story">{list.map((h, i) => <li key={i}><span className="in-dot" aria-hidden /><p><strong>{eventText(h.what, h.n)}</strong><small>{dateTime(h.at, tz)}{h.who ? ` · ${h.who}` : ''}{h.state ? ` · ${word(h.state)}` : ''}</small></p></li>)}</ol>;
}
function Facts({ rows }: { rows: [string, React.ReactNode][] }) { return <dl className="in-facts">{rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>; }

function PackageView({ pack, failed, tz }: { pack: Pack | null; failed: boolean; tz: string }) {
  if (!pack) return failed ? null : <Waiting />;
  const f = pack.facts, next = f.notice?.next_at as string | undefined;
  return <>
    <Facts rows={[['Situação', STATUS_LABEL[f.status] || f.status], ['Na portaria', f.picked_at ? null : waited(f.received_at, pack.as_of)], ['Local', f.place || (f.picked_at ? null : 'Sem local registrado')], ['Destinatário', f.who], ['Transportadora', f.carrier], ['Rastreio', f.tracking], ['Recebida por', f.received_by], ['Entregador', f.courier], ['Retirada por', f.picked_by], ['Motivo', f.reason && word(f.reason)]]} />
    {f.cause && <section className="in-plan" data-tone={tone(f.cause) === 'neutral' ? 'accent' : tone(f.cause)} aria-label="Causa"><span className="in-plan-icon" aria-hidden><Lightbulb /></span><div><p className="in-kicker">Por que continua aqui</p><h3>{word(f.cause)}</h3>{next && !['recusada', 'sem_contato'].includes(f.cause) && <p>{Date.parse(next) <= Date.parse(pack.as_of) ? 'Um novo aviso manual já pode sair.' : `Novo aviso manual a partir de ${dateTime(next, tz)}.`}</p>}</div></section>}
    <section className="in-block" aria-label="História"><h3>História da encomenda</h3>{pack.history.length ? <Story list={pack.history} tz={tz} /> : <p className="in-note">Nenhum evento registrado.</p>}</section>
  </>;
}

function RecordView({ req, trail, tz, close }: { req: InsightRequest; trail: Pack['history'] | null; tz: string; close: (then?: () => void) => void }) {
  const r = req.record!;
  return <>
    {r.tags.length > 0 && <p className="in-tags">{r.tags.map(([l, k]) => <Badge key={l} tone={(k || 'neutral') as any}>{l}</Badge>)}</p>}
    {r.facts.length > 0 && <section className="in-block" aria-label="Informações"><h3>Informações</h3><ul className="in-lines">{r.facts.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
    {r.more && <section className="in-block" aria-label="Conteúdo"><h3>Conteúdo</h3><div>{r.more}</div></section>}
    {r.actions && <section className="in-block" aria-label="O que você pode fazer"><h3>O que você pode fazer</h3>{r.actions(close) || <p className="in-note">Nenhuma ação disponível nesta situação.</p>}</section>}
    {r.id && <section className="in-block" aria-label="Trilha"><h3>Quem fez o quê</h3>{!trail ? <Waiting /> : trail.length ? <Story list={trail} tz={tz} /> : <p className="in-note">Nenhuma ação registrada na auditoria para este item.</p>}</section>}
  </>;
}
