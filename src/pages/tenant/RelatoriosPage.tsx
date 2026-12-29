import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PackageTrackingModal, type TrackingItem } from './PackageTrackingModal';
import { LateLine, NoticeModal, useNotices, type NoticePackage } from './PackageNotice';
import { Download, FileSpreadsheet, FileText, X } from 'lucide-react';
import { rpc } from '../../lib/api';
import { OpenCard } from '../../components/insight/OpenCard';
import { useTenant } from '../../lib/tenant';
import { useUnitLabels } from '../../hooks/useUnitLabels';
import { onLink, query, useQuery } from '../../lib/router';
import { dateTime, download, STATUS_LABEL, toCsv, unitName } from '../../lib/format';
import { RELATIONS, relationLabel } from '../../lib/resident-signup';
import { parseReportQuery } from '../../lib/report-query';
import { Alert, Badge, Button, Card, Empty, Field, Input, Select, Spinner, toast } from '../../components/ui';
import { PageHead } from '../../components/desk';

/**
 * Relatórios da administração: encomendas e moradores/unidades.
 * Filtros aplicados NO SERVIDOR (report_packages / report_residents); lista, totais e exportações
 * usam exatamente o mesmo recorte. Exportação busca todas as páginas do recorte (cursor).
 */
const ymd = (tz: string, delta = 0) => new Date(Date.now() + delta * 86400000).toLocaleDateString('en-CA', { timeZone: tz });
const n = (v: unknown) => Number(v || 0).toLocaleString('pt-BR');
const RES_STATUS: Record<string, [string, 'success' | 'warning' | 'danger' | 'neutral']> = {
  active: ['Ativo', 'success'], pending: ['Pendente', 'warning'], rejected: ['Recusado', 'danger'], revoked: ['Inativo', 'neutral'],
};
const VIA: Record<string, string> = { portaria: 'Portaria', totem: 'Totem' };

type Opt = { blocks: string[]; units: { id: string; block: string | null; label: string }[]; carriers: string[]; operators: { id: string; name: string; role: string }[] };
type PkgFilters = Partial<Record<'block' | 'unit' | 'carrier' | 'status' | 'received_from' | 'received_to' | 'picked_from' | 'picked_to' | 'operator' | 'recipient' | 'search' | 'registered_via' | 'waiting_hours' | 'notice', string>>;

const NOTICE_SET: Record<string, string> = { agora: 'Podem receber aviso agora', depois: 'Esperam o próximo horário', recusada: 'Recusadas pelo morador' };
/** Prazo do atalho: 1 a 720 horas; fora disso, 72. */
/** Instante do cartão que abriu a lista. Só vale recente: passado de um dia ou no futuro, conta de novo agora. */
const cardMoment = (v: string | null) => { const at = Date.parse(v || ''); return Number.isFinite(at) && at <= Date.now() + 60e3 && at > Date.now() - 864e5 ? new Date(at).toISOString() : ''; };
const waitingLimit = (v: string | null) => (/^\d{1,3}$/.test(v || '') && Number(v) >= 1 && Number(v) <= 720 ? String(Number(v)) : '72');

/** Remove vazios (o servidor recusa chaves desconhecidas, aceita vazias, mas a URL fica limpa). */
const clean = <T extends Record<string, string | undefined>>(f: T) => Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as T;

type Plan = import('../../components/insight/logic').Decision;
/** Leitura de cada total do relatório: o que ele pede e quais encomendas da própria lista estão por trás. */
function packageNote(label: string, s: any, rows: any[], tz: string, labels: any, filters: string[]) {
  const late = (p: any) => (p.picked_up_at ? Date.parse(p.picked_up_at) - Date.parse(p.received_at) : 0), open = (p: any) => ['RECEBIDA', 'ARMAZENADA'].includes(p.status), out = (p: any) => ['CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA'].includes(p.status);
  const [plan, list]: [Plan, any[]] = label === 'Aguardando retirada' ? [s.pending ? { title: 'Avisar quem ainda não retirou', why: `${n(s.pending)} das ${n(s.total)} deste filtro continuam na portaria. Comece pelas mais antigas.`, tone: 'warning', steps: [{ label: 'Ver paradas há 72 h ou mais', to: 'relatorios?status=PENDENTES&antigas=1' }] } : { title: 'Nada parado neste filtro', why: 'Todas já saíram.', tone: 'success', steps: [] }, rows.filter(open).sort((a, b) => a.received_at.localeCompare(b.received_at))]
    : label === 'Exceções' ? [s.exceptions ? { title: 'Conferir o motivo de cada exceção', why: 'Devolução, cancelamento e extravio saem do estoque sem retirada. O motivo fica em cada linha.', tone: 'warning', steps: [] } : { title: 'Nenhuma exceção', why: 'Nenhuma encomenda devolvida, cancelada ou extraviada neste filtro.', tone: 'success', steps: [] }, rows.filter(out)]
    : label === 'Tempo médio até retirada' ? [{ title: s.avg_pickup_h > 48 ? 'Encurtar o tempo de guarda' : s.avg_pickup_h == null ? 'Ainda sem base' : 'Tempo de guarda curto', why: s.avg_pickup_h == null ? 'Nenhuma retirada neste filtro.' : 'A média sobe com poucos casos muito longos. Veja abaixo os que mais pesaram.', tone: s.avg_pickup_h > 48 ? 'warning' : 'accent', steps: s.avg_pickup_h > 48 ? [{ label: 'Ajustar lembretes', to: 'configuracoes?m=comunicacoes' }] : [] }, rows.filter((p) => p.picked_up_at).sort((a, b) => late(b) - late(a))]
    : label === 'Retiradas' ? [{ title: 'Só acompanhar', why: `${n(s.picked)} de ${n(s.total)} deste filtro já saíram.`, tone: 'accent', steps: [] }, rows.filter((p) => p.picked_up_at)]
    : [{ title: 'Só acompanhar', why: s.by_carrier?.[0] ? `${s.by_carrier[0].carrier} trouxe mais: ${n(s.by_carrier[0].n)}.` : 'Mude os filtros para comparar.', tone: 'accent', steps: [] }, rows];
  return { plan, calc: `${filters.join(', ')}. O total considera todas; os casos abaixo saem das linhas já carregadas na tela.`, facts: ([['Encomendas', n(s.total)], ['Aguardando retirada', n(s.pending)], ['Retiradas', n(s.picked)], ['Exceções', n(s.exceptions)]] as [string, string][]).filter(([k]) => k !== label),
    lines: { title: 'Casos nesta lista', rows: list.map((p) => ({ title: unitName(p.unit_block, p.unit_label, labels) || 'Unidade não informada', sub: [p.carrier, `recebida em ${dateTime(p.received_at, tz)}`, p.picked_up_at && `retirada em ${dateTime(p.picked_up_at, tz)}`, p.resolution_reason].filter(Boolean).join(' · '), tag: [STATUS_LABEL[p.status] || p.status] as [string] })) } };
}
function residentNote(label: string, s: any, rows: any[], labels: any) {
  const empty = s.units - s.occupied, plan: Plan = label === 'Cadastros pendentes' ? (s.pending ? { title: 'Aprovar ou recusar os pedidos', why: 'Sem aprovação, a pessoa não recebe avisos.', tone: 'warning', steps: [{ label: 'Revisar pedidos', to: 'pessoas?aba=solicitacoes' }] } : { title: 'Nenhum cadastro esperando', why: 'Todos foram decididos.', tone: 'success', steps: [] })
    : empty > 0 ? { title: 'Convidar as unidades sem morador', why: `${n(empty)} de ${n(s.units)} unidades não têm morador ativo: ninguém recebe aviso.`, tone: 'warning', steps: [{ label: 'Abrir moradores', to: 'pessoas' }] } : { title: 'Todas as unidades têm morador', why: 'Os avisos têm para quem ir.', tone: 'success', steps: [] };
  const list = label === 'Cadastros pendentes' ? rows.filter((r) => r.status === 'pending') : label === 'Unidades no recorte' ? rows.filter((r) => !r.full_name) : rows.filter((r) => r.status === 'active');
  return { plan, calc: 'Conta as unidades e pessoas dos filtros da tela.', facts: ([['Unidades no recorte', n(s.units)], ['Com morador ativo', n(s.occupied)], ['Moradores ativos', n(s.active)], ['Cadastros pendentes', n(s.pending)]] as [string, string][]).filter(([k]) => k !== label),
    lines: { title: label === 'Unidades no recorte' ? 'Sem morador nesta lista' : 'Pessoas nesta lista', rows: list.map((r) => ({ title: r.full_name || unitName(r.block, r.label, labels) || 'Unidade', sub: r.full_name ? unitName(r.block, r.label, labels) : 'Sem morador cadastrado' })) } };
}

export function RelatoriosPage() {
  const t = useTenant();
  const [kind, setKind] = useState<'encomendas' | 'moradores' | 'envios'>(() => { const q = query('tipo'); return q === 'moradores' || q === 'envios' ? q : 'encomendas'; });
  // O atalho do painel e o "Limpar filtro" mudam só a URL: a lista acompanha sem sair da página.
  const status = useQuery('status'), old = useQuery('antigas'), wait = useQuery('horas'), moment = useQuery('em');
  const [opt, setOpt] = useState<Opt | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { rpc<Opt>('report_filter_options', { p_tenant: t.tenant.id }).then(setOpt).catch((e) => setError(e.message)); }, [t.tenant.id]);
  if (error) return <Alert tone="danger">{error}</Alert>;
  return (
    <div className="space-y-4">
      <PageHead title="Relatórios" sub="Consulte, filtre e exporte encomendas, moradores e mensagens." />
      <div className="dk-page">
        <div role="tablist" aria-label="Tipo de relatório" className="dk-seg dk-sections">
          {([['encomendas', 'Encomendas'], ['moradores', 'Moradores e unidades'], ['envios', 'Mensagens enviadas']] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>{l}</button>
          ))}
        </div>
      </div>
      {!opt ? <Spinner /> : kind === 'encomendas' ? <PackagesReport key={`${status}|${old}|${wait}|${moment}`} opt={opt} /> : kind === 'moradores' ? <ResidentsReport opt={opt} /> : <SendsReport opt={opt} />}
    </div>
  );
}

function PackagesReport({ opt }: { opt: Opt }) {
  const t = useTenant();
  const labels = useUnitLabels();
  const tz = t.tenant.timezone;
  const [editing, setEditing] = useState<TrackingItem | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [notice, setNotice] = useState<NoticePackage | null>(null);
  const manager = t.link.role === 'admin';
  const notices = useNotices(t.tenant.id, manager);
  // Atalho do painel: o prazo do cartão vem no endereço; o antigo, sem prazo, continua valendo 72 h.
  const oldOnly = query('antigas') === '1', limit = oldOnly ? waitingLimit(query('horas')) : '', [from, setFrom] = useState(() => (oldOnly ? cardMoment(query('em')) : ''));
  const [f, setF] = useState<PkgFilters>(() => ({
    received_from: oldOnly ? '' : ymd(tz, -29), received_to: oldOnly ? '' : ymd(tz), status: query('status') || (oldOnly ? 'PENDENTES' : ''), waiting_hours: limit,
  }));
  const [advanced, setAdvanced] = useState(false);
  const [ask, setAsk] = useState('');
  const [asked, setAsked] = useState<{ understood: string[]; ignored: string[]; ranking: number | null } | null>(null);
  const rankRef = React.useRef<HTMLDivElement>(null);
  const runAsk = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ask.trim()) return;
    const r = parseReportQuery(ask, { today: ymd(tz), blocks: opt.blocks, units: opt.units, carriers: opt.carriers });
    setF(r.filters); setAsked(r);
    if (r.ranking) setTimeout(() => rankRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 600);
  };
  const [rows, setRows] = useState<any[] | null>(null);
  const [sum, setSum] = useState<any>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filters = useMemo(() => clean(f), [f]);
  const key = JSON.stringify(filters);
  const units = opt.units.filter((u) => !f.block || (u.block || '').toUpperCase() === f.block.toUpperCase());

  const gen = React.useRef(0);
  const load = useCallback(async () => {
    const g = ++gen.current;
    setRows(null); setSum(null); setError(null);
    try {
      const list = (f: object) => rpc<any[]>('report_packages', { p_tenant: t.tenant.id, p_filters: f, p_limit: 100 }), total = rpc<any>('report_packages_summary', { p_tenant: t.tenant.id, p_filters: filters.waiting_hours && from ? { ...filters, as_of: from } : filters });
      // Por tempo de espera, a lista usa o mesmo instante do total; páginas e exportação repetem esse instante.
      const [r, s] = filters.waiting_hours ? await total.then(async (s) => [await list({ ...filters, as_of: from || s.as_of }), s] as const) : await Promise.all([list(filters), total]);
      if (g !== gen.current) return;
      setRows(r); setSum(s); setMore(r.length === 100);
    } catch (e: any) { if (g === gen.current) setError(e.message); }
  }, [t.tenant.id, key, from]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const id = setTimeout(load, 250); return () => clearTimeout(id); }, [load]);

  const exact = filters.waiting_hours && (from || sum?.as_of) ? { ...filters, as_of: from || sum.as_of } : filters;
  const loadMore = async () => {
    const last = rows![rows!.length - 1];
    const r = await rpc<any[]>('report_packages', { p_tenant: t.tenant.id, p_filters: exact, p_limit: 100, p_cursor_at: last.received_at, p_cursor_id: last.id });
    setRows([...rows!, ...r]); setMore(r.length === 100);
  };
  const fetchAll = async () => {
    const out: any[] = [];
    let cur: any = null;
    for (;;) {
      const page = await rpc<any[]>('report_packages', { p_tenant: t.tenant.id, p_filters: exact, p_limit: 1000, p_cursor_at: cur?.received_at || null, p_cursor_id: cur?.id || null });
      out.push(...page);
      if (page.length < 1000) return out;
      cur = page[page.length - 1];
    }
  };
  const COLS: [string, string][] = [['unit', 'Unidade'], ['carrier', 'Transportadora'], ['tracking_code', 'Rastreio'], ['protocol', 'Protocolo'], ['recipient_name', 'Destinatário'],
    ['status_label', 'Situação'], ['received', 'Recebida em'], ['received_by_name', 'Recebida por'], ['picked', 'Retirada em'], ['picked_up_by_name', 'Retirada por'],
    ['delivered_by_name', 'Entregue por'], ['hours_waiting', 'Horas até a retirada'], ['via', 'Registro'], ['resolution_reason', 'Motivo da exceção']];
  const shape = (p: any) => ({ ...p, unit: unitName(p.unit_block, p.unit_label, labels), status_label: STATUS_LABEL[p.status] || p.status, received: dateTime(p.received_at, tz),
    picked: dateTime(p.picked_up_at, tz), via: VIA[p.registered_via] || p.registered_via });
  const base = f.waiting_hours ? `encomendas-${t.tenant.slug}-aguardando-${f.waiting_hours}h` : `encomendas-${t.tenant.slug}-${f.received_from || 'inicio'}-a-${f.received_to || 'hoje'}`;
  const describe = () => [
    f.waiting_hours ? `Aguardando há ${f.waiting_hours} h ou mais em ${dateTime(from || sum?.as_of || new Date().toISOString(), tz)}` : f.received_from || f.received_to ? `Recebidas de ${f.received_from || 'início'} a ${f.received_to || 'hoje'}` : 'Todo o período',
    f.block && unitName(f.block, null, labels), f.unit && (() => { const u = opt.units.find((x) => x.id === f.unit); return u ? unitName(u.block, u.label, labels) : null; })(),
    f.status && (f.status === 'PENDENTES' ? 'Pendentes' : STATUS_LABEL[f.status]), f.carrier && f.carrier,
    f.operator && `Equipe: ${opt.operators.find((o) => o.id === f.operator)?.name}`, f.picked_from || f.picked_to ? `Retiradas de ${f.picked_from || 'início'} a ${f.picked_to || 'hoje'}` : null,
    f.notice && NOTICE_SET[f.notice], f.waiting_hours && (f.received_from || f.received_to) ? `Recebidas de ${f.received_from || 'início'} a ${f.received_to || 'hoje'}` : null,
    f.recipient && `Destinatário: ${f.recipient}`, f.search && `Busca: ${f.search}`,
  ].filter(Boolean) as string[];
  const exp = async (type: 'csv' | 'xlsx' | 'pdf') => {
    setBusy(type);
    try {
      const all = (await fetchAll()).map(shape), PDF_MAX = 2000;
      if (type === 'pdf' && all.length > PDF_MAX) toast.info(`O PDF lista as ${n(PDF_MAX)} mais recentes de ${n(all.length)}. Os totais são do conjunto inteiro. Para a lista completa, use CSV ou Excel.`);
      if (type === 'csv') download(`${base}.csv`, toCsv(all, COLS));
      else if (type === 'xlsx') {
        const { xlsx } = await import('../../lib/xlsx');
        const s = sum || {};
        download(`${base}.xlsx`, xlsx([
          { name: 'Encomendas', rows: [COLS.map(([, h]) => h), ...all.map((r) => COLS.map(([k]) => r[k] ?? ''))] },
          { name: 'Resumo', rows: [['Indicador', 'Valor'], ['Total', s.total], ['Aguardando retirada', s.pending], ['Retiradas', s.picked], ['Exceções', s.exceptions], ['Tempo médio até retirada (h)', s.avg_pickup_h ?? ''], [], ['Filtros', describe().join(' · ')]] },
          { name: 'Por transportadora', rows: [['Transportadora', 'Encomendas'], ...(s.by_carrier || []).map((x: any) => [x.carrier, x.n])] },
          { name: 'Top unidades', rows: [['Unidade', 'Encomendas'], ...(s.top_units || []).map((x: any) => [x.unit, x.n])] },
        ]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      } else {
        const { dashboardPdf } = await import('../../lib/dashboard-pdf');
        const s = sum || {};
        const bytes = await dashboardPdf(`Relatório de encomendas — ${t.branding?.display_name || t.tenant.name}`,
          [...describe(), `Gerado em ${dateTime(new Date().toISOString(), tz)}`], [
            { name: 'Indicadores', rows: [['Indicador', 'Valor'], ['Total', s.total], ['Aguardando retirada', s.pending], ['Retiradas', s.picked], ['Exceções', s.exceptions], ['Tempo médio até retirada (h)', s.avg_pickup_h ?? '—']] },
            { name: 'Por transportadora', rows: [['Transportadora', 'Encomendas'], ...(s.by_carrier || []).map((x: any) => [x.carrier, x.n])] },
            { name: 'Unidades que mais receberam', rows: [['Unidade', 'Encomendas'], ...(s.top_units || []).map((x: any) => [x.unit, x.n])] },
            { name: all.length > PDF_MAX ? `Encomendas (${n(PDF_MAX)} mais recentes de ${n(all.length)}; lista completa em CSV ou Excel)` : `Encomendas (${all.length})`, rows: [['Unidade', 'Transportadora', 'Situação', 'Recebida', 'Retirada por'], ...all.slice(0, PDF_MAX).map((r) => [r.unit, r.carrier, r.status_label, r.received, r.picked_up_by_name || '—'])] },
          ]);
        download(`${base}.pdf`, bytes, 'application/pdf');
      }
    } catch (e: any) { toast.error(e.message); } finally { setBusy(null); }
  };
  const set = (k: keyof PkgFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value, ...(k === 'block' ? { unit: '' } : {}) });
  const active = describe().length - 1 + (f.received_from || f.received_to ? 0 : 0);
  const presets: [string, () => void][] = [
    ['Últimos 30 dias', () => setF({ received_from: ymd(tz, -29), received_to: ymd(tz) })],
    ['Este ano', () => setF({ received_from: `${ymd(tz).slice(0, 4)}-01-01`, received_to: ymd(tz) })],
    ['Pendentes agora', () => setF({ status: 'PENDENTES' })],
    ['Paradas há 72 h ou mais', () => setF({ status: 'PENDENTES', waiting_hours: '72' })],
  ];

  return (
    <div className="space-y-4">
      {editing && <PackageTrackingModal key={editing.id} edit={correcting} item={editing} tenantId={t.tenant.id} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); toast.success('Rastreio atualizado.'); void load(); }}
        onCorrected={(_, message) => { setEditing(null); toast.success(message); void load(); }} />}
      {notice && <NoticeModal pkg={notice} state={notices.map[notice.id]} known={notices.known} onRefresh={notices.reload} onClose={() => setNotice(null)} onDone={(message) => { setNotice(null); toast.success(message); void notices.reload(); }} />}
      {oldOnly && <Alert tone="info">Mostrando encomendas aguardando há {limit} h ou mais.{from ? <> Contadas em {dateTime(from, tz)}, o mesmo instante do painel. <button type="button" className="underline min-h-11" onClick={() => setFrom('')}>Contar agora</button> · </> : ' '}<a className="underline" href={`/c/${t.tenant.slug}/relatorios`} onClick={onLink}>Limpar filtro</a></Alert>}
      <Card className="space-y-2">
        <form onSubmit={runAsk} className="flex flex-wrap gap-2 items-end">
          <div className="flex-1 min-w-[14rem]"><Field label="Pergunte ao relatório" hint='Ex.: "pendentes do apartamento 204 do bloco A", "ranking das 10 unidades que mais receberam no ano", "retiradas em março"'>
            <Input value={ask} maxLength={200} onChange={(e) => setAsk(e.target.value)} /></Field></div>
          <Button type="submit" disabled={!ask.trim()}>Buscar</Button>
        </form>
        {asked && <p className="text-xs text-muted" role="status">{asked.understood.length ? <>Entendi: <strong>{asked.understood.join(' · ')}</strong>. Os filtros abaixo foram preenchidos e podem ser ajustados.</> : 'Não identifiquei filtros nessa pergunta. Use os campos abaixo.'}
          {asked.ignored.length > 0 && <> Não usei: {asked.ignored.join(', ')}.</>}</p>}
      </Card>
      <Card className="space-y-3" data-tour="painel-exportar">
        <div className="flex flex-wrap gap-2">{presets.map(([l, fn]) => <Button key={l} variant="secondary" className="min-h-9 text-xs" onClick={fn}>{l}</Button>)}</div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Field label="Recebidas de"><Input type="date" value={f.received_from || ''} max={f.received_to || undefined} onChange={set('received_from')} /></Field>
          <Field label="até"><Input type="date" value={f.received_to || ''} min={f.received_from || undefined} onChange={set('received_to')} /></Field>
          <Field label="Situação"><Select value={f.status || ''} onChange={set('status')}>
            <option value="">Todas</option><option value="PENDENTES">Pendentes (aguardando retirada)</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Transportadora / origem"><Select value={f.carrier || ''} onChange={set('carrier')}>
            <option value="">Todas</option>{opt.carriers.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          {opt.blocks.length > 0 && <Field label={labels.group}><Select value={f.block || ''} onChange={set('block')}>
            <option value="">Todos</option>{opt.blocks.map((b) => <option key={b} value={b}>{b}</option>)}</Select></Field>}
          <Field label="Unidade"><Select value={f.unit || ''} onChange={set('unit')}>
            <option value="">Todas</option>{units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, labels)}</option>)}</Select></Field>
          <Field label="Rastreio ou protocolo"><Input value={f.search || ''} maxLength={80} onChange={set('search')} placeholder="BR123…, PP-…" /></Field>
          <Field label="Destinatário"><Input value={f.recipient || ''} maxLength={80} onChange={set('recipient')} /></Field>
        </div>
        <button type="button" className="text-sm underline text-secondary" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? 'Menos filtros' : 'Mais filtros (entrega, equipe, registro)'}</button>
        {advanced && <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Field label="Retiradas de"><Input type="date" value={f.picked_from || ''} onChange={set('picked_from')} /></Field>
          <Field label="até"><Input type="date" value={f.picked_to || ''} onChange={set('picked_to')} /></Field>
          <Field label="Porteiro / responsável"><Select value={f.operator || ''} onChange={set('operator')}>
            <option value="">Toda a equipe</option>{opt.operators.map((o) => <option key={o.id} value={o.id}>{o.name}{o.role === 'admin' ? ' (administração)' : ''}</option>)}</Select></Field>
          <Field label="Registrada pelo"><Select value={f.registered_via || ''} onChange={set('registered_via')}>
            <option value="">Qualquer</option><option value="portaria">Portaria</option><option value="totem">Totem</option></Select></Field>
        </div>}
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <div className="flex flex-wrap gap-1 text-xs">{describe().map((d) => <Badge key={d} tone="neutral">{d}</Badge>)}
            {active > 0 && <button className="inline-flex items-center gap-1 underline text-muted" onClick={() => setF({})}><X className="w-3 h-3" aria-hidden /> Limpar filtros</button>}</div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => exp('csv')} loading={busy === 'csv'} disabled={!!busy || !sum?.total}><Download className="w-4 h-4" aria-hidden /> CSV</Button>
            <Button variant="secondary" onClick={() => exp('xlsx')} loading={busy === 'xlsx'} disabled={!!busy || !sum?.total}><FileSpreadsheet className="w-4 h-4" aria-hidden /> Excel</Button>
            <Button variant="secondary" onClick={() => exp('pdf')} loading={busy === 'pdf'} disabled={!!busy || !sum?.total}><FileText className="w-4 h-4" aria-hidden /> PDF</Button>
          </div>
        </div>
      </Card>
      {error && <Alert tone="danger">{error}</Alert>}
      {sum && <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {([['Encomendas', sum.total], ['Aguardando retirada', sum.pending], ['Retiradas', sum.picked], ['Exceções', sum.exceptions], ['Tempo médio até retirada', sum.avg_pickup_h == null ? '—' : `${String(sum.avg_pickup_h).replace('.', ',')} h`]] as [string, any][]).map(([l, v]) => (
          <OpenCard key={l} title={l} value={typeof v === 'number' ? n(v) : v} note={packageNote(l, sum, rows || [], tz, labels, describe())}><p className="text-xs text-muted">{l}</p><p className="text-2xl font-semibold tabular-nums mt-1">{typeof v === 'number' ? n(v) : v}</p></OpenCard>
        ))}
      </div>}
      {sum?.late && <Card className="space-y-2 text-sm">
        <p><strong>Atrasada não é o mesmo que poder avisar de novo.</strong> Das {n(sum.late.agora + sum.late.depois + sum.late.recusada)} deste filtro, {n(sum.late.agora)} {sum.late.agora === 1 ? 'pode' : 'podem'} receber aviso manual agora, {n(sum.late.depois)} {sum.late.depois === 1 ? 'ainda espera' : 'ainda esperam'} o próximo horário e {n(sum.late.recusada)} {sum.late.recusada === 1 ? 'foi recusada' : 'foram recusadas'} pelo morador.</p>
        <div role="group" aria-label="Aviso manual" className="flex flex-wrap gap-2">{([['', 'Todas as atrasadas'], ...Object.entries(NOTICE_SET)] as [string, string][]).map(([k, l]) => <Button key={k} variant="secondary" className="text-xs" aria-pressed={(f.notice || '') === k} onClick={() => setF({ ...f, notice: k })}>{l}</Button>)}</div>
        <p className="text-xs text-muted">O próximo horário aparece em cada encomenda. Os lembretes automáticos seguem o intervalo do condomínio.</p>
      </Card>}
      {sum && sum.total > 0 && <div className="grid lg:grid-cols-2 gap-3">
        <Bars title="Por transportadora / origem" items={sum.by_carrier.map((x: any) => [x.carrier, x.n])} />
        <div ref={rankRef}><Bars title={`Unidades que mais receberam${asked?.ranking ? ` (top ${Math.min(asked.ranking, 10)})` : ''}`} items={sum.top_units.slice(0, asked?.ranking || 10).map((x: any) => [x.unit || '—', x.n])} /></div>
      </div>}
      <Card>
        {!rows ? <Spinner /> : rows.length === 0 ? <Empty title="Nenhuma encomenda com esses filtros" /> : (
          <div className="overflow-x-auto -mx-4 sm:mx-0">
            <table className="dk-sheet w-full text-sm">
              <thead className="text-left text-muted"><tr>{['Unidade', 'Transportadora', 'Rastreio / protocolo', 'Recebida', 'Situação', 'Retirada por', 'Equipe'].map((h) => <th key={h} className="py-2 pr-3 first:pl-4 sm:first:pl-0 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((p) => (
                  <tr key={p.id} className="align-top">
                    <td data-label="Unidade" className="py-2 pr-3 pl-4 sm:pl-0 whitespace-nowrap">{unitName(p.unit_block, p.unit_label, labels)}</td>
                    <td data-label="Transportadora" className="pr-3">{p.carrier}</td>
                    <td data-label="Rastreio / protocolo" className="pr-3 text-xs"><span className="font-mono">{p.tracking_code || '—'}</span>{manager && <span className="flex gap-3"><button type="button" className="min-h-11 text-secondary underline" onClick={() => { setCorrecting(false); setEditing(p); }}>Foto e rastreio</button><button type="button" className="min-h-11 text-secondary underline" onClick={() => { setCorrecting(true); setEditing(p); }}>Editar</button></span>}{p.protocol && <span className="block text-muted">{p.protocol}</span>}</td>
                    <td data-label="Recebida" className="pr-3 whitespace-nowrap">{dateTime(p.received_at, tz)}</td>
                    <td data-label="Situação" className="pr-3">{STATUS_LABEL[p.status] || p.status}{manager && !p.rejected_at && <LateLine p={p} state={notices.map[p.id]} known={notices.known} onRetry={notices.reload} onSend={() => setNotice(p)} />}{p.rejected_at && p.late && <Badge tone="danger">Recusada pelo morador</Badge>}</td>
                    <td data-label="Retirada por" className="pr-3">{p.picked_up_by_name ? <>{p.picked_up_by_name}<span className="block text-xs text-muted">{dateTime(p.picked_up_at, tz)}</span></> : '—'}</td>
                    <td data-label="Equipe" className="text-xs text-muted">{p.received_by_name}{p.delivered_by_name && p.delivered_by_name !== p.received_by_name ? ` → ${p.delivered_by_name}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows && <p className="text-xs text-muted mt-2">Mostrando {n(rows.length)} de {n(sum?.total)}.</p>}
        {more && <Button variant="ghost" className="mt-2" onClick={loadMore}>Carregar mais</Button>}
      </Card>
    </div>
  );
}

/** Barras horizontais acessíveis (valor em texto; barra é decorativa). */
function Bars({ title, items }: { title: string; items: [string, number][] }) {
  const max = Math.max(1, ...items.map(([, v]) => v));
  return (
    <Card className="space-y-2">
      <p className="font-semibold text-sm">{title}</p>
      <ul className="space-y-1.5">{items.slice(0, 10).map(([l, v]) => (
        <li key={l} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-sm">
          <span className="truncate" title={l}>{l}</span>
          <span className="h-2.5 rounded-full bg-surface-2 overflow-hidden" aria-hidden><span className="block h-full bg-primary rounded-full" style={{ width: `${(v / max) * 100}%` }} /></span>
          <span className="tabular-nums text-muted">{n(v)}</span>
        </li>
      ))}</ul>
    </Card>
  );
}

const SEND_EVENT: Record<string, string> = {
  package_received: 'Encomenda chegou', package_picked_up: 'Encomenda retirada', package_reminder: 'Lembrete de retirada',
  access_received: 'Cadastro recebido', access_decision: 'Resposta do cadastro', resident_invite: 'Convite para cadastro',
};
const SEND_CH: Record<string, string> = { whatsapp: 'WhatsApp', email: 'E-mail', push: 'Aplicativo' };
const sendState = (r: any): [string, 'success' | 'warning' | 'danger' | 'neutral'] =>
  r.status === 'delivered' ? ['Entregue', 'success']
    : r.status === 'accepted' ? ['Enviado', 'success']
    : r.status === 'failed' ? [r.attempts >= 5 ? 'Falhou' : 'Falhou, vai tentar de novo', 'danger']
    : r.status === 'disabled' ? ['Não enviado', 'neutral'] : ['Na fila', 'warning'];
type SendFilters = Partial<Record<'from' | 'to' | 'block' | 'unit' | 'channel' | 'status' | 'search', string>>;

/** Histórico de envios aos moradores (outbox): prova de envio por unidade/morador/canal. "Enviado" = aceito pelo provedor. */
function SendsReport({ opt }: { opt: Opt }) {
  const t = useTenant();
  const labels = useUnitLabels();
  const tz = t.tenant.timezone;
  const [f, setF] = useState<SendFilters>(() => ({ from: ymd(tz, -29), to: ymd(tz) }));
  const [rows, setRows] = useState<any[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filters = useMemo(() => clean(f), [f]);
  const key = JSON.stringify(filters);
  const page = (limit: number, cur?: any) => rpc<any[]>('notification_log', { p_tenant: t.tenant.id, p_filters: filters, p_limit: limit,
    p_cursor_at: cur?.created_at || null, p_cursor_id: cur?.id || null });
  useEffect(() => {
    setRows(null); setError(null);
    const id = setTimeout(() => page(100).then((r) => { setRows(r); setMore(r.length === 100); }).catch((e) => setError(e.message)), 250);
    return () => clearTimeout(id);
  }, [t.tenant.id, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadMore = async () => { const r = await page(100, rows![rows!.length - 1]); setRows([...rows!, ...r]); setMore(r.length === 100); };
  const units = opt.units.filter((u) => !f.block || (u.block || '').toUpperCase() === f.block.toUpperCase());
  const set = (k: keyof SendFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value, ...(k === 'block' ? { unit: '' } : {}) });
  const COLS: [string, string][] = [['created', 'Gerado em'], ['unit', 'Unidade'], ['person', 'Morador'], ['channel_label', 'Canal'], ['recipient', 'Destino'],
    ['event_label', 'Mensagem'], ['package', 'Encomenda'], ['state', 'Situação'], ['sent', 'Enviado em'], ['provider_ref', 'Protocolo do provedor'], ['last_error', 'Motivo da falha']];
  const shape = (r: any) => ({ ...r, created: dateTime(r.created_at, tz), unit: r.unit_label ? unitName(r.unit_block, r.unit_label, labels) : '', channel_label: SEND_CH[r.channel] || r.channel,
    recipient: r.recipient || (r.channel === 'push' ? 'Aplicativo do morador' : ''), event_label: SEND_EVENT[r.event] || r.event,
    package: [r.carrier, r.tracking_code].filter(Boolean).join(' · '), state: sendState(r)[0], sent: r.sent_at ? dateTime(r.sent_at, tz) : '',
    last_error: r.status === 'failed' || r.status === 'disabled' ? r.last_error || '' : '' });
  const exp = async (type: 'csv' | 'xlsx' | 'pdf') => {
    setBusy(type);
    try {
      const all: any[] = [];
      for (let cur: any = null; ;) { const p = await page(1000, cur); all.push(...p); if (p.length < 1000) break; cur = p[p.length - 1]; }
      const out = all.map(shape);
      const base = `envios-${t.tenant.slug}-${f.from || 'inicio'}-a-${f.to || 'hoje'}`;
      if (type === 'csv') download(`${base}.csv`, toCsv(out, COLS));
      else if (type === 'xlsx') {
        const { xlsx } = await import('../../lib/xlsx');
        download(`${base}.xlsx`, xlsx([{ name: 'Envios', rows: [COLS.map(([, h]) => h), ...out.map((r) => COLS.map(([k]) => r[k] ?? ''))] }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      } else {
        const { dashboardPdf } = await import('../../lib/dashboard-pdf');
        download(`${base}.pdf`, await dashboardPdf(`Mensagens enviadas aos moradores — ${t.branding?.display_name || t.tenant.name}`,
          [`Período: ${f.from || 'início'} a ${f.to || 'hoje'}`, `"Enviado" = aceito pelo provedor (WhatsApp/e-mail) no horário indicado.`, `Gerado em ${dateTime(new Date().toISOString(), tz)}`],
          [{ name: `Envios (${out.length})`, rows: [['Enviado em', 'Unidade', 'Morador', 'Canal', 'Destino', 'Mensagem', 'Situação'],
            ...out.slice(0, 2000).map((r) => [r.sent || r.created, r.unit, r.person || '', r.channel_label, r.recipient, r.event_label, r.state])] }]), 'application/pdf');
      }
    } catch (e: any) { toast.error(e.message); } finally { setBusy(null); }
  };
  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <p className="text-sm text-muted">Tudo o que o sistema enviou aos moradores: avisos de encomenda, lembretes, cadastro e convites. Use quando um morador disser que não recebeu.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Field label="De"><Input type="date" value={f.from || ''} max={f.to || undefined} onChange={set('from')} /></Field>
          <Field label="até"><Input type="date" value={f.to || ''} min={f.from || undefined} onChange={set('to')} /></Field>
          {opt.blocks.length > 0 && <Field label={labels.group}><Select value={f.block || ''} onChange={set('block')}><option value="">Todos</option>{opt.blocks.map((b) => <option key={b}>{b}</option>)}</Select></Field>}
          <Field label="Unidade"><Select value={f.unit || ''} onChange={set('unit')}><option value="">Todas</option>{units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, labels)}</option>)}</Select></Field>
          <Field label="Canal"><Select value={f.channel || ''} onChange={set('channel')}><option value="">Todos</option>{Object.entries(SEND_CH).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Situação"><Select value={f.status || ''} onChange={set('status')}>
            <option value="">Todas</option><option value="sent">Enviado</option><option value="failed">Falhou</option><option value="pending">Na fila</option><option value="not_sent">Não enviado</option></Select></Field>
          <Field label="Morador ou contato"><Input value={f.search || ''} maxLength={80} onChange={set('search')} placeholder="Nome, e-mail ou celular" /></Field>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          <Button variant="secondary" onClick={() => exp('csv')} loading={busy === 'csv'} disabled={!!busy || !rows?.length}><Download className="w-4 h-4" aria-hidden /> CSV</Button>
          <Button variant="secondary" onClick={() => exp('xlsx')} loading={busy === 'xlsx'} disabled={!!busy || !rows?.length}><FileSpreadsheet className="w-4 h-4" aria-hidden /> Excel</Button>
          <Button variant="secondary" onClick={() => exp('pdf')} loading={busy === 'pdf'} disabled={!!busy || !rows?.length}><FileText className="w-4 h-4" aria-hidden /> PDF</Button>
        </div>
      </Card>
      {error && <Alert tone="danger">{error}</Alert>}
      <Card>
        {!rows ? <Spinner /> : rows.length === 0 ? <Empty title="Nenhum envio com esses filtros" /> : (
          <div className="overflow-x-auto -mx-4 sm:mx-0">
            <table className="dk-sheet w-full text-sm">
              <thead className="text-left text-muted"><tr>{['Data', 'Unidade', 'Morador / destino', 'Canal', 'Mensagem', 'Situação'].map((h) => <th key={h} className="py-2 pr-3 first:pl-4 sm:first:pl-0 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => { const s = shape(r); const [label, tone] = sendState(r); return (
                  <tr key={r.id} className="align-top">
                    <td data-label="Data" className="py-2 pr-3 pl-4 sm:pl-0 whitespace-nowrap">{s.sent || s.created}{s.sent && s.sent !== s.created && <span className="block text-xs text-muted">gerado {s.created}</span>}</td>
                    <td data-label="Unidade" className="pr-3 whitespace-nowrap">{s.unit || '—'}</td>
                    <td data-label="Morador / destino" className="pr-3">{r.person || <span className="text-muted">—</span>}<span className="block text-xs text-muted break-all">{s.recipient}</span></td>
                    <td data-label="Canal" className="pr-3">{s.channel_label}</td>
                    <td data-label="Mensagem" className="pr-3">{s.event_label}{s.package && <span className="block text-xs text-muted">{s.package}</span>}</td>
                    <td data-label="Situação"><Badge tone={tone}>{label}</Badge>{s.last_error && <span className="block text-xs text-muted">{s.last_error}</span>}
                      {r.provider_ref && <span className="block text-xs text-muted font-mono" title="Identificador do envio no provedor">{r.provider_ref}</span>}</td>
                  </tr>
                ); })}
              </tbody>
            </table>
          </div>
        )}
        {rows && rows.length > 0 && <p className="text-xs text-muted mt-2">"Enviado" significa que o WhatsApp/e-mail aceitou a mensagem no horário mostrado. Se o morador não viu, confira o destino (número/e-mail) e a caixa de spam.</p>}
        {more && <Button variant="ghost" className="mt-2" onClick={loadMore}>Carregar mais</Button>}
      </Card>
    </div>
  );
}

function ResidentsReport({ opt }: { opt: Opt }) {
  const t = useTenant();
  const labels = useUnitLabels();
  const [f, setF] = useState<Partial<Record<'block' | 'unit' | 'status' | 'occupancy' | 'search' | 'relation', string>>>({});
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const filters = useMemo(() => clean(f), [f]);
  const key = JSON.stringify(filters);
  useEffect(() => {
    setRows(null); setError(null);
    const id = setTimeout(() => rpc<any[]>('report_residents', { p_tenant: t.tenant.id, p_filters: filters }).then(setRows).catch((e) => setError(e.message)), 250);
    return () => clearTimeout(id);
  }, [t.tenant.id, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const units = opt.units.filter((u) => !f.block || (u.block || '').toUpperCase() === f.block.toUpperCase());
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value, ...(k === 'block' ? { unit: '' } : {}) });
  const stats = useMemo(() => {
    if (!rows) return null;
    const unitsSet = new Map<string, boolean>();
    for (const r of rows) unitsSet.set(r.unit_id, (unitsSet.get(r.unit_id) || false) || r.status === 'active');
    return { units: unitsSet.size, occupied: [...unitsSet.values()].filter(Boolean).length,
      active: rows.filter((r) => r.status === 'active').length, pending: rows.filter((r) => r.status === 'pending').length };
  }, [rows]);
  const COLS: [string, string][] = [['unit', 'Unidade'], ['full_name', 'Morador'], ['relation_label', 'Perfil'], ['status_label', 'Situação'], ['email', 'E-mail'], ['phone', 'Celular'], ['since_fmt', 'Desde']];
  const shape = (r: any) => ({ ...r, unit: unitName(r.block, r.label, labels), status_label: r.status ? RES_STATUS[r.status][0] : 'Sem morador', relation_label: relationLabel(r.relation) || '', since_fmt: r.since ? dateTime(r.since, t.tenant.timezone) : '' });
  const exp = async (type: 'csv' | 'xlsx' | 'pdf') => {
    setBusy(type);
    try {
      const all = rows!.map(shape);
      const base = `moradores-${t.tenant.slug}`;
      if (type === 'csv') download(`${base}.csv`, toCsv(all, COLS));
      else if (type === 'xlsx') {
        const { xlsx } = await import('../../lib/xlsx');
        download(`${base}.xlsx`, xlsx([{ name: 'Moradores', rows: [COLS.map(([, h]) => h), ...all.map((r) => COLS.map(([k]) => r[k] ?? ''))] }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      } else {
        const { dashboardPdf } = await import('../../lib/dashboard-pdf');
        download(`${base}.pdf`, await dashboardPdf(`Moradores e unidades — ${t.branding?.display_name || t.tenant.name}`,
          [`${n(stats?.units)} unidade(s) · ${n(stats?.occupied)} com morador ativo · ${n(stats?.active)} morador(es) ativo(s) · ${n(stats?.pending)} pendente(s)`, `Gerado em ${dateTime(new Date().toISOString(), t.tenant.timezone)}`],
          [{ name: 'Moradores', rows: [['Unidade', 'Morador', 'Situação', 'Celular'], ...all.map((r) => [r.unit, r.full_name || '—', r.status_label, r.phone || ''])] }]), 'application/pdf');
      }
    } catch (e: any) { toast.error(e.message); } finally { setBusy(null); }
  };
  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <div className="grid sm:grid-cols-2 lg:grid-cols-6 gap-3">
          {opt.blocks.length > 0 && <Field label={labels.group}><Select value={f.block || ''} onChange={set('block')}><option value="">Todos</option>{opt.blocks.map((b) => <option key={b}>{b}</option>)}</Select></Field>}
          <Field label="Unidade"><Select value={f.unit || ''} onChange={set('unit')}><option value="">Todas</option>{units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, labels)}</option>)}</Select></Field>
          <Field label="Situação do morador"><Select value={f.status || ''} onChange={set('status')}><option value="">Todas</option>{Object.entries(RES_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Perfil"><Select value={f.relation || ''} onChange={set('relation')}><option value="">Todos</option>{RELATIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Ocupação"><Select value={f.occupancy || ''} onChange={set('occupancy')}><option value="">Todas as unidades</option><option value="with">Com morador ativo</option><option value="without">Sem morador cadastrado</option></Select></Field>
          <Field label="Buscar"><Input value={f.search || ''} maxLength={80} onChange={set('search')} placeholder="Nome, e-mail, unidade" /></Field>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          <Button variant="secondary" onClick={() => exp('csv')} loading={busy === 'csv'} disabled={!!busy || !rows?.length}><Download className="w-4 h-4" aria-hidden /> CSV</Button>
          <Button variant="secondary" onClick={() => exp('xlsx')} loading={busy === 'xlsx'} disabled={!!busy || !rows?.length}><FileSpreadsheet className="w-4 h-4" aria-hidden /> Excel</Button>
          <Button variant="secondary" onClick={() => exp('pdf')} loading={busy === 'pdf'} disabled={!!busy || !rows?.length}><FileText className="w-4 h-4" aria-hidden /> PDF</Button>
        </div>
      </Card>
      {error && <Alert tone="danger">{error}</Alert>}
      {stats && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {([['Unidades no recorte', stats.units], ['Com morador ativo', stats.occupied], ['Moradores ativos', stats.active], ['Cadastros pendentes', stats.pending]] as [string, number][]).map(([l, v]) =>
          <OpenCard key={l} title={l} value={n(v)} note={residentNote(l, stats, rows || [], labels)}><p className="text-xs text-muted">{l}</p><p className="text-2xl font-semibold tabular-nums mt-1">{n(v)}</p></OpenCard>)}
      </div>}
      <Card>
        {!rows ? <Spinner /> : rows.length === 0 ? <Empty title="Nada com esses filtros" /> : (
          <div className="overflow-x-auto -mx-4 sm:mx-0">
            <table className="dk-sheet w-full text-sm">
              <thead className="text-left text-muted"><tr>{['Unidade', 'Morador', 'Situação', 'Contato', 'Desde'].map((h) => <th key={h} className="py-2 pr-3 first:pl-4 sm:first:pl-0 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((r, i) => (
                  <tr key={`${r.unit_id}-${r.user_id || i}`}>
                    <td data-label="Unidade" className="py-2 pr-3 pl-4 sm:pl-0 whitespace-nowrap">{unitName(r.block, r.label, labels)}{!r.unit_active && <span className="text-xs text-muted"> (inativa)</span>}</td>
                    <td data-label="Morador" className="pr-3">{r.full_name || <span className="text-muted">—</span>}{relationLabel(r.relation) && <span className="block text-xs text-muted">{relationLabel(r.relation)}</span>}</td>
                    <td data-label="Situação" className="pr-3">{r.status ? <Badge tone={RES_STATUS[r.status][1]}>{RES_STATUS[r.status][0]}</Badge> : <span className="text-muted">Sem morador</span>}</td>
                    <td data-label="Contato" className="pr-3 text-xs break-all">{r.email}{r.phone && <span className="block text-muted">{r.phone}</span>}</td>
                    <td data-label="Desde" className="text-xs text-muted whitespace-nowrap">{r.since ? dateTime(r.since, t.tenant.timezone) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
