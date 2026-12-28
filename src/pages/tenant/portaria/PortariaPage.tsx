import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, BellRing, CalendarDays, FileText, MapPin, MoreVertical, PackageCheck, PackagePlus, PencilLine, Search, Tablet, Undo2 } from 'lucide-react';
import { navigate, query } from '../../../lib/router';
import { useRealtime, useTenant } from '../../../lib/tenant';
import { rpc } from '../../../lib/api';
import { dateTime, STATUS_LABEL, unitName } from '../../../lib/format';
import { listPackages, loadStorage, loadUnits, PackageRow, StorageLoc, UnitRow } from '../../../lib/packages';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, toast } from '../../../components/ui';
import { PageTitle } from '../atlantico/context';
import { PrimeHero, usePrime } from '../../prime/context';
import { CarrierLogo } from '../../../components/CarrierLogo';
import { ReceiveForm } from './ReceiveForm';
import { BatchIcon, BatchReceive, RecentBatches } from './BatchReceive';
import { PickupModal, type PickupStart } from './PickupFlow';
import { PackageTrackingModal } from '../PackageTrackingModal';
import { isLate, LateLine, NoticeModal, ReopenModal, useNotices } from '../PackageNotice';
import { ReceiptModal } from '../Receipt';

/**
 * Tela inicial da portaria: duas ações grandes (Receber, Entregar) que abrem o passo a passo em pop-up,
 * e embaixo só a lista do que aguarda retirada. Histórico fica numa aba à parte.
 * `totem` = balcão da equipe logada: mesmos fluxos, botões maiores, sem histórico.
 */
export function PortariaPage({ totem = false }: { totem?: boolean }) {
  const t = useTenant();
  const prime = usePrime();
  const [view, setView] = useState<'aguardando' | 'historico'>('aguardando');
  const [units, setUnits] = useState<UnitRow[] | null>(null);
  const [storage, setStorage] = useState<StorageLoc[]>([]);
  const [pending, setPending] = useState<PackageRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receive, setReceive] = useState(() => query('aba') === 'receber');
  const [batch, setBatch] = useState(() => query('aba') === 'lote');
  const [batchOpen, setBatchOpen] = useState<string | null>(null);
  const [pickup, setPickup] = useState<PickupStart | null>(() => (query('aba') === 'entregar' ? {} : null));
  const [receipt, setReceipt] = useState<string | null>(null);
  const [confirmPre, setConfirmPre] = useState<PackageRow | null>(null);
  const [actions, setActions] = useState<PackageRow | null>(null);
  const [tracking, setTracking] = useState<PackageRow | null>(null);
  // Administração: editar o registro, avisar as paradas há 72 h ou mais e reabrir exceção.
  const manager = !totem && t.link.role === 'admin';
  const [editing, setEditing] = useState<PackageRow | null>(null);
  const [notice, setNotice] = useState<PackageRow | null>(null);
  const [reopen, setReopen] = useState<PackageRow | null>(null);
  const [lateOnly, setLateOnly] = useState(() => query('antigas') === '1');
  const notices = useNotices(t.tenant.id, manager);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [move, setMove] = useState<PackageRow | null>(null);
  const [resolve, setResolve] = useState<PackageRow | null>(null);
  const [rejected, setRejected] = useState<PackageRow | null>(null);
  const [search, setSearch] = useState('');
  const [flags, setFlags] = useState<Record<string, PackageFlag>>({});

  const refresh = useCallback(async () => {
    try {
      setPending(await listPackages(t.tenant.id, { status: 'PENDENTES', limit: 300 }));
      const f = await rpc<PackageFlag[]>('staff_package_flags', { p_tenant: t.tenant.id }).catch(() => []);
      setFlags(Object.fromEntries(f.map((x) => [x.id, x])));
    } catch (e: any) {
      setError(e.message);
    }
  }, [t.tenant.id]);

  useEffect(() => {
    Promise.all([loadUnits(t.tenant.id), loadStorage(t.tenant.id)])
      .then(([u, s]) => { setUnits(u); setStorage(s); })
      .catch((e) => setError(e.message));
    refresh();
  }, [t.tenant.id, refresh]);
  useRealtime('packages', t.tenant.id, refresh);

  const pre = (pending || []).filter((p) => p.status === 'PRE_REGISTRADA');
  const waiting = (pending || []).filter((p) => p.status !== 'PRE_REGISTRADA');
  const late = manager ? waiting.filter((p) => isLate(p) && !flags[p.id]?.rejected_at) : [];
  const base = manager && lateOnly ? late : waiting;
  const q = search.trim().toLowerCase();
  // Recusadas pelo morador primeiro (precisam de devolução).
  const filtered = (q ? base.filter((p) => `${p.unit_block || ''} ${p.unit_label || ''} ${p.tracking_code || ''} ${p.recipient_name || ''}`.toLowerCase().includes(q)) : base)
    .slice().sort((a, b) => Number(!!flags[b.id]?.rejected_at) - Number(!!flags[a.id]?.rejected_at));
  const noUnits = units?.length === 0;
  const big = `${totem ? 'min-h-24 text-xl' : 'min-h-16 text-base'} rounded-2xl font-semibold flex items-center justify-center gap-2`;

  const problems = <>
    {error && <Alert tone="danger">{error}</Alert>}
    {noUnits && <Alert tone="warning">Nenhuma unidade cadastrada ainda. O administrador cadastra em “Unidades e moradores”.</Alert>}
  </>;
  const searchBox = <Input aria-label="Buscar por unidade, rastreio ou nome" placeholder="Buscar por unidade, rastreio ou nome" value={search} onChange={(e) => setSearch(e.target.value)} />;
  const rowActions = (p: PackageRow) => <>
    {flags[p.id]?.rejected_at ? <Button variant="danger" onClick={() => setRejected(p)}><Undo2 className="w-4 h-4" /> Resolver recusa</Button>
      : <Button variant="secondary" className={prime ? 'pr-soft' : ''} onClick={() => setPickup({ pkg: p })}>Entregar</Button>}
    <Button variant="ghost" className="px-2" aria-label={`Mais ações de ${unitName(p.unit_block, p.unit_label, t.unitLabels)}`} onClick={() => setActions(p)}><MoreVertical className="w-5 h-5" /></Button>
  </>;

  return (
    <div className={prime ? 'pr-stack' : 'space-y-4'}>
      {prime ? <>
        {problems}
        <PrimeHero eyebrow={<><CalendarDays aria-hidden /><span>{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: t.tenant.timezone })}</span></>}
          heading={<h1>{totem ? 'Totem da portaria' : 'Encomendas'}</h1>} data-totem={totem || undefined}>
          <div className="pr-hero-main" data-tour="portaria-abas">
            <button type="button" disabled={!units || noUnits} onClick={() => setReceive(true)} aria-label="Receber encomenda" className="pr-cta"><PackagePlus aria-hidden /><span>Receber<span className="pr-wide"> encomenda</span></span></button>
            <button type="button" onClick={() => setPickup({})} aria-label="Entregar ao morador"><PackageCheck aria-hidden /><span>Entregar<span className="pr-wider"> ao morador</span></span></button>
            <button type="button" disabled={!units || noUnits} onClick={() => setBatch(true)} aria-label="Receber várias de uma vez (fotos)"><BatchIcon aria-hidden /><span className="pr-narrow">Em lote</span><span className="pr-wider">Receber várias de uma vez (fotos)</span></button>
          </div>
          {totem ? <button type="button" className="pr-hero-link" onClick={() => navigate(`/c/${t.tenant.slug}/portaria`)}>Voltar às encomendas</button>
            : <button type="button" className="pr-hero-link" onClick={() => navigate(`/c/${t.tenant.slug}/totem-equipe`)}><Tablet aria-hidden /> Abrir totem</button>}
        </PrimeHero>
        {prime.invites}
      </> : <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PageTitle>{totem ? 'Totem da portaria' : 'Encomendas'}</PageTitle>
        {totem ? <Button variant="ghost" onClick={() => navigate(`/c/${t.tenant.slug}/portaria`)}>Voltar às encomendas</Button>
          : <Button variant="ghost" onClick={() => navigate(`/c/${t.tenant.slug}/totem-equipe`)}><Tablet className="w-4 h-4" /> Abrir totem</Button>}
      </div>
      {problems}
      <div className="grid grid-cols-2 gap-3" data-tour="portaria-abas">
        <button type="button" disabled={!units || noUnits} onClick={() => setReceive(true)} className={`${big} bg-primary text-primary-fg disabled:opacity-50`}>
          <PackagePlus className="w-6 h-6 shrink-0" aria-hidden /> Receber encomenda
        </button>
        <button type="button" onClick={() => setPickup({})} className={`${big} bg-surface border border-line`}>
          <PackageCheck className="w-6 h-6 shrink-0" aria-hidden /> Entregar ao morador
        </button>
        <button type="button" disabled={!units || noUnits} onClick={() => setBatch(true)}
          className={`col-span-2 ${totem ? 'min-h-16 text-lg' : 'min-h-12 text-sm'} rounded-2xl font-semibold flex items-center justify-center gap-2 border border-dashed border-line bg-surface disabled:opacity-50`}>
          <BatchIcon className="w-5 h-5 shrink-0" aria-hidden /> Receber várias de uma vez (fotos)
        </button>
      </div>
      </>}

      <RecentBatches key={String(batch || batchOpen)} onOpen={setBatchOpen} />

      {!totem && pre.length > 0 && (
        <Card className="space-y-2">
          <p className="font-semibold">Deixadas no totem — confira antes de avisar ({pre.length})</p>
          {pre.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
              <span className="text-sm">{p.carrier} · {p.tracking_code || 'sem rastreio'} · {p.unit_label ? unitName(p.unit_block, p.unit_label, t.unitLabels) : 'unidade não informada'} · {p.courier_name || ''}</span>
              <Button variant="secondary" onClick={() => setConfirmPre(p)}>Conferir</Button>
            </div>
          ))}
        </Card>
      )}

      {prime && (
        <section className="pr-panel" aria-label={totem ? 'Aguardando retirada' : 'Listas de encomendas'} data-tour={view === 'aguardando' ? 'aguardando-lista' : undefined}>
          <div className="pr-panel-head">
            {totem ? <p className="pr-panel-title">Aguardando retirada ({waiting.length})</p> : (
              <div role="tablist" aria-label="Listas de encomendas" className="pr-panel-tabs">
                <button type="button" role="tab" aria-selected={view === 'aguardando'} onClick={() => setView('aguardando')}>Aguardando retirada <span className="pr-count" data-loading={!pending || undefined}><i>(</i>{waiting.length}<i>)</i></span></button>
                <button type="button" role="tab" aria-selected={view === 'historico'} onClick={() => setView('historico')} data-tour="historico-busca">Histórico</button>
              </div>
            )}
            {view === 'aguardando' && <div className="pr-search"><Search aria-hidden />{searchBox}</div>}
          </div>
          {view === 'historico' ? <HistorySearch onReceipt={setReceipt} version={historyVersion} />
            : !pending ? <Spinner /> : filtered.length === 0 ? <Empty title="Nada aguardando retirada" /> : <>
              <div className="pr-columns" aria-hidden><span>Encomenda</span><span>Destinatário</span><span>Recebida em</span><span>Local</span><span>Ações</span></div>
              <ul className="pr-rows">
                {filtered.map((p) => { const f = flags[p.id], [day, time] = dateTime(p.received_at, t.tenant.timezone).split(', '); return (
                  <li key={p.id} data-rejected={!!f?.rejected_at || undefined}>
                    <CarrierLogo name={p.carrier} />
                    <div className="pr-parcel"><p>{p.carrier}</p><p>{p.tracking_code || 'sem rastreio'}</p></div>
                    <div className="pr-to"><p>{unitName(p.unit_block, p.unit_label, t.unitLabels)}{f?.unidentified_reason && <> <Badge tone="warning">Morador não identificado</Badge></>}</p>{p.recipient_name && <p>{p.recipient_name}</p>}</div>
                    <div className="pr-meta"><p className="pr-when"><span>{day}</span>{time && <><i>, </i><span>{time}</span></>}</p>{p.storage_code ? <p className="pr-where"><span><MapPin aria-hidden />{p.storage_code}</span></p> : <p className="pr-none" aria-hidden>—</p>}</div>
                    {f?.rejected_at && <p className="pr-refused">🚫 Recusada pelo morador: {REJECTION_TEXT[f.rejection_reason || 'other']}{f.rejection_note ? ` — ${f.rejection_note}` : ''}.</p>}
                    <div className="pr-do">{rowActions(p)}</div>
                  </li>
                ); })}
              </ul>
            </>}
        </section>
      )}
      {!prime && !totem && (
        <div className="flex gap-1 border-b border-line" role="tablist" aria-label="Listas de encomendas">
          {([['aguardando', `Aguardando retirada (${waiting.length})`], ['historico', 'Histórico']] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)} data-tour={id === 'historico' ? 'historico-busca' : undefined}
              className={`min-h-11 px-3 text-sm font-semibold border-b-2 -mb-px ${view === id ? 'border-primary text-text' : 'border-transparent text-muted'}`}>{label}</button>
          ))}
        </div>
      )}

      {!prime && view === 'aguardando' && (
        <Card className="space-y-3" data-tour="aguardando-lista">
          {totem && <p className="font-semibold">Aguardando retirada ({waiting.length})</p>}
          {searchBox}
          {manager && late.length > 0 && <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por tempo de espera">
            {([[false, `Todas (${waiting.length})`], [true, `Há mais de 72 h (${late.length})`]] as const).map(([v, l]) => (
              <Button key={l} variant={lateOnly === v ? 'primary' : 'secondary'} aria-pressed={lateOnly === v} onClick={() => setLateOnly(v)}>{l}</Button>))}
          </div>}
          {!pending ? <Spinner /> : filtered.length === 0 ? <Empty title="Nada aguardando retirada" /> : (
            <ul className="divide-y divide-line">
              {filtered.map((p) => { const f = flags[p.id]; return (
                <li key={p.id} className={`py-3 ${f?.rejected_at ? 'border-l-4 border-danger bg-danger-bg pl-3 -ml-1 rounded-r-lg' : ''}`}><div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-start gap-3"><CarrierLogo name={p.carrier} /><div className="min-w-0">
                    <p className="font-medium">{unitName(p.unit_block, p.unit_label, t.unitLabels)} <span className="text-muted font-normal">· {p.carrier}</span>
                      {f?.unidentified_reason && <> <Badge tone="warning">Morador não identificado</Badge></>}</p>
                    {f?.rejected_at && <p className="text-sm font-semibold text-danger">🚫 Recusada pelo morador: {REJECTION_TEXT[f.rejection_reason || 'other']}{f.rejection_note ? ` — ${f.rejection_note}` : ''}.</p>}
                    <p className="text-xs text-muted break-words">{[p.recipient_name, p.tracking_code || 'sem rastreio', dateTime(p.received_at, t.tenant.timezone), p.storage_code].filter(Boolean).join(' · ')}</p>
                  </div></div>
                  <div className="flex shrink-0 gap-1">
                    {rowActions(p)}
                  </div></div>
                  {manager && !f?.rejected_at && <LateLine p={p} state={notices.map[p.id]} onSend={() => setNotice(p)} />}
                </li>
              ); })}
            </ul>
          )}
        </Card>
      )}
      {view === 'aguardando' && <KeywordsCard />}
      {!prime && view === 'historico' && <HistorySearch onReceipt={setReceipt} version={historyVersion} onEdit={manager ? setTracking : undefined} onReopen={manager ? setReopen : undefined} />}

      {batch && units && !noUnits && <BatchReceive units={units} storage={storage} onClose={() => setBatch(false)} onDone={refresh} />}
      {batchOpen && units && <BatchReceive key={batchOpen} resume={batchOpen} units={units} storage={storage} onClose={() => setBatchOpen(null)} onDone={refresh} />}
      {receive && units && !noUnits && <ReceiveForm units={units} storage={storage} onDone={refresh} onClose={() => setReceive(false)} />}
      {confirmPre && units && <ReceiveForm units={units} storage={storage} preregistered={confirmPre} onDone={refresh} onClose={() => setConfirmPre(null)} />}
      {pickup && <PickupModal start={pickup} waiting={waiting.filter((p) => !flags[p.id]?.rejected_at)} onClose={() => setPickup(null)} onDone={refresh} onReceipt={setReceipt} />}
      {receipt && <ReceiptModal packageId={receipt} onClose={() => setReceipt(null)} />}
      {tracking && <PackageTrackingModal key={tracking.id} tenantId={t.tenant.id} item={tracking} onClose={() => setTracking(null)}
        onSaved={() => { setTracking(null); toast.success('Rastreio atualizado.'); setHistoryVersion((v) => v + 1); void refresh(); }}
        onCorrected={(_, message) => { setTracking(null); toast.success(message); setHistoryVersion((v) => v + 1); void refresh(); }} />}
      {editing && <PackageTrackingModal key={`e-${editing.id}`} edit tenantId={t.tenant.id} item={editing} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); toast.success('Rastreio atualizado.'); void refresh(); }} onCorrected={(_, message) => { setEditing(null); toast.success(message); void refresh(); }} />}
      {notice && <NoticeModal pkg={notice} state={notices.map[notice.id]} onRefresh={notices.reload} onClose={() => setNotice(null)} onDone={(message) => { setNotice(null); toast.success(message); void notices.reload(); }} />}
      {reopen && <ReopenModal pkg={reopen} onClose={() => setReopen(null)} onDone={() => { setReopen(null); toast.success('Encomenda reaberta. Ela voltou para a lista de espera.'); setHistoryVersion((v) => v + 1); void refresh(); }} />}
    {actions && (
        <Modal title={`${unitName(actions.unit_block, actions.unit_label, t.unitLabels)} · ${actions.carrier}`} onClose={() => setActions(null)}>
          <div className="space-y-3">
            <p className="text-sm text-muted">
              {actions.received_by_name && <>Recebido por {actions.received_by_name}. </>}{actions.courier_name && <>Entregador: {actions.courier_name}. </>}{actions.notified_at ? 'Moradores avisados.' : 'Aviso ainda não enviado.'}
            </p>
            {manager && <Button className="w-full" onClick={() => { setEditing(actions); setActions(null); }}><PencilLine className="w-4 h-4" /> Editar encomenda</Button>}
            {manager && isLate(actions) && !flags[actions.id]?.rejected_at && <Button variant="secondary" className="w-full" onClick={() => { setNotice(actions); setActions(null); }}><BellRing className="w-4 h-4" /> Enviar aviso ao morador</Button>}
            {manager && <Button variant="secondary" className="w-full" onClick={() => { setTracking(actions); setActions(null); }}>Foto e rastreio</Button>}
          {storage.length > 0 && <Button variant="secondary" className="w-full" onClick={() => { setMove(actions); setActions(null); }}><ArrowRightLeft className="w-4 h-4" /> Mover de local</Button>}
            <Button variant="secondary" className="w-full" onClick={() => { setResolve(actions); setActions(null); }}>Registrar exceção (devolução, extravio…)</Button>
          </div>
        </Modal>
      )}
      {move && <MoveModal pkg={move} storage={storage} onClose={() => setMove(null)} onDone={() => { setMove(null); refresh(); }} />}
      {rejected && units && <RejectedModal pkg={rejected} flag={flags[rejected.id]} units={units} onClose={() => setRejected(null)}
        onReturn={() => { setResolve(rejected); setRejected(null); }} onDone={() => { setRejected(null); refresh(); }} />}
      {resolve && <ResolveModal pkg={resolve} initialReason={flags[resolve.id]?.rejected_at ? `Recusada pelo morador: ${REJECTION_TEXT[flags[resolve.id].rejection_reason || 'other']}${flags[resolve.id].rejection_note ? ` — ${flags[resolve.id].rejection_note}` : ''}`.slice(0, 300) : ''}
        onClose={() => setResolve(null)} onDone={() => { setResolve(null); refresh(); }} />}
    </div>
  );
}

interface PackageFlag { id: string; rejected_at: string | null; rejection_reason: string | null; rejection_note: string | null; unidentified_reason: string | null }
export const REJECTION_TEXT: Record<string, string> = { wrong_unit: 'não é desta unidade', cancelled: 'compra cancelada', other: 'outro motivo' };
interface KeywordRow { id: string; keyword: string; carrier: string | null; recipient_name: string | null; note: string | null; valid_until: string | null; expires_at: string | null;
  unit_block: string | null; unit_label: string; created_by_name: string | null }

/** Palavras-chave ativas informadas pelos moradores (RLS/RPC: só equipe do condomínio e a própria unidade). */
function KeywordsCard() {
  const t = useTenant();
  const [rows, setRows] = useState<KeywordRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => rpc<KeywordRow[]>('list_delivery_keywords', { p_tenant: t.tenant.id }).then(setRows).catch(() => setRows([])), [t.tenant.id]);
  useEffect(() => { load(); }, [load]);
  const use = async (k: KeywordRow) => {
    setBusy(k.id);
    try { await rpc('delivery_keyword_mark_used', { p_tenant: t.tenant.id, p_id: k.id }); toast.success('Palavra-chave marcada como utilizada.'); load(); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(null); }
  };
  if (!rows || rows.length === 0) return null;
  return (
    <Card className="space-y-2" role="region" aria-label="Palavras-chave dos moradores">
      <p className="font-semibold">🔑 Palavras-chave dos moradores ({rows.length})</p>
      <ul className="divide-y divide-line">
        {rows.map((k) => (
          <li key={k.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm">
              <p><strong>{unitName(k.unit_block, k.unit_label, t.unitLabels)}</strong>{k.created_by_name ? ` · ${k.created_by_name}` : ''}{k.carrier ? ` · ${k.carrier}` : ''}</p>
              <p className="text-xl font-bold tracking-wide text-secondary">{k.keyword}</p>
              {(k.recipient_name || k.note || k.valid_until || k.expires_at) && <p className="text-xs text-muted">{[k.recipient_name && `Para ${k.recipient_name}`, k.note,
                k.expires_at ? `até ${dateTime(k.expires_at, t.tenant.timezone)}` : k.valid_until && `até ${k.valid_until.split('-').reverse().join('/')}`].filter(Boolean).join(' · ')}</p>}
            </div>
            <Button variant="secondary" loading={busy === k.id} onClick={() => use(k)}>Marcar como utilizada</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function HistorySearch({ onReceipt, onEdit, onReopen, version = 0 }: { onReceipt: (id: string) => void; onEdit?: (p: PackageRow) => void; onReopen?: (p: PackageRow) => void; version?: number }) {
  const t = useTenant();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PackageRow[] | null>(null);
  const [searched, setSearched] = useState<string | null>(null);
  const search = useCallback(async (text: string) => {
    try { setRows(await listPackages(t.tenant.id, { search: text, limit: 50 })); setSearched(text); } catch (err: any) { toast.error(err.message); }
  }, [t.tenant.id]);
  const run = async (e: React.FormEvent) => { e.preventDefault(); await search(q); };
  // Depois de corrigir uma encomenda, repete a última busca para mostrar o registro atualizado.
  useEffect(() => { if (version && searched !== null) void search(searched); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card className="space-y-3" data-tour="historico-busca">
      <form onSubmit={run} className="flex gap-2 items-end">
        <div className="flex-1"><Field label="Histórico completo"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rastreio, unidade ou nome" /></Field></div>
        <Button type="submit" variant="secondary">Buscar</Button>
      </form>
      {rows && (rows.length === 0 ? <Empty title="Nada encontrado" /> : (
        <ul className="divide-y divide-line">
          {rows.map((p) => (
            <li key={p.id} className="py-2 flex flex-wrap justify-between gap-2 text-sm">
              <span>{unitName(p.unit_block, p.unit_label, t.unitLabels)} · {p.carrier} · {p.tracking_code || '—'} · {dateTime(p.received_at, t.tenant.timezone)}</span>
              <span className="flex items-center gap-2">
                <Badge tone={p.status === 'RETIRADA' ? 'success' : ['CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA'].includes(p.status) ? 'danger' : 'warning'}>{STATUS_LABEL[p.status]}</Badge>
                {p.status === 'RETIRADA' && <button className="text-secondary underline inline-flex items-center gap-1" onClick={() => onReceipt(p.id)}><FileText className="w-3 h-3" />Comprovante</button>}
                {onEdit && <button type="button" className="min-h-11 text-secondary underline" onClick={() => onEdit(p)}>Foto e rastreio</button>}
                {onReopen && ['CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA'].includes(p.status) && <button type="button" className="min-h-11 text-secondary underline" onClick={() => onReopen(p)}>Reabrir</button>}
              </span>
            </li>
          ))}
        </ul>
      ))}
    </Card>
  );
}

function MoveModal({ pkg, storage, onClose, onDone }: { pkg: PackageRow; storage: StorageLoc[]; onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await rpc('move_package', { p_tenant: t.tenant.id, p_package: pkg.id, p_storage_location: to, p_reason: null });
      toast.success('Encomenda movida.');
      onDone();
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Mover encomenda" onClose={onClose}>
      <div className="space-y-4">
        <Field label="Novo local"><Select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Selecione…</option>{storage.filter((s) => s.id !== pkg.storage_location_id).map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}</Select></Field>
        <Button disabled={!to} loading={busy} onClick={go} className="w-full">Mover</Button>
      </div>
    </Modal>
  );
}

function ResolveModal({ pkg, initialReason = '', onClose, onDone }: { pkg: PackageRow; initialReason?: string; onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const [status, setStatus] = useState('DEVOLVIDA');
  const [reason, setReason] = useState(initialReason);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await rpc('resolve_package', { p_tenant: t.tenant.id, p_package: pkg.id, p_status: status, p_reason: reason });
      toast.success('Exceção registrada.');
      onDone();
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Registrar exceção" onClose={onClose}>
      <div className="space-y-4">
        <Field label="Situação">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="DEVOLVIDA">Devolvida ao remetente/transportadora</option>
            {t.link.role === 'admin' && <option value="CANCELADA">Cancelada (registro indevido)</option>}
            {t.link.role === 'admin' && <option value="EXTRAVIADA">Extraviada</option>}
          </Select>
        </Field>
        <Field label="Motivo" hint="Mínimo de 10 caracteres. Fica no histórico."><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
        <Button loading={busy} onClick={go} disabled={reason.trim().length < 10} className="w-full">Registrar</Button>
      </div>
    </Modal>
  );
}

/** Encomenda recusada pelo morador: trocar para a unidade certa, manter na mesma (recusa por engano) ou devolver. */
function RejectedModal({ pkg, flag, units, onClose, onReturn, onDone }: { pkg: PackageRow; flag?: PackageFlag; units: UnitRow[]; onClose: () => void; onReturn: () => void; onDone: () => void }) {
  const t = useTenant();
  const [mode, setMode] = useState<'redirect' | 'undo'>(flag?.rejection_reason === 'wrong_unit' ? 'redirect' : 'undo');
  const [unit, setUnit] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const others = units.filter((u) => u.id !== pkg.unit_id);
  const target = mode === 'undo' ? pkg.unit_id : unit;
  const go = async () => {
    if (!target) { toast.error('Escolha a unidade correta.'); return; }
    setBusy(true);
    try {
      const r = await rpc<{ redirected: boolean; unit: string | null }>('package_redirect_rejected', { p_tenant: t.tenant.id, p_package: pkg.id, p_unit: target, p_reason: reason });
      toast.success(r.redirected ? `Encomenda enviada para ${r.unit || 'a unidade escolhida'}. Os moradores foram avisados.` : 'Recusa desfeita. A encomenda voltou a aguardar retirada.');
      onDone();
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Resolver recusa do morador" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm">{unitName(pkg.unit_block, pkg.unit_label, t.unitLabels)} · {pkg.carrier}{pkg.tracking_code ? ` · ${pkg.tracking_code}` : ''}</p>
        {flag?.rejected_at && <Alert tone="warning">Recusada: {REJECTION_TEXT[flag.rejection_reason || 'other']}{flag.rejection_note ? ` — ${flag.rejection_note}` : ''}.</Alert>}
        <Field label="O que fazer">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'redirect' | 'undo')}>
            <option value="redirect">Trocar para a unidade certa</option>
            <option value="undo">Manter nesta unidade (recusa por engano)</option>
          </Select>
        </Field>
        {mode === 'redirect' && <Field label="Unidade correta" hint="Os moradores da nova unidade recebem o aviso de chegada.">
          <Select value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="">Escolha a unidade</option>
            {others.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}
          </Select>
        </Field>}
        <Field label="Motivo" hint="Mínimo de 10 caracteres. Fica no histórico."><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
        <Button loading={busy} onClick={go} disabled={reason.trim().length < 10 || (mode === 'redirect' && !unit)} className="w-full">
          {mode === 'redirect' ? 'Enviar para a unidade certa' : 'Desfazer recusa'}
        </Button>
        <Button variant="secondary" className="w-full" disabled={busy} onClick={onReturn}><Undo2 className="w-4 h-4" /> Devolver ao remetente</Button>
      </div>
    </Modal>
  );
}
