import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ArrowRightLeft, BellRing, FileText, MapPin, MoreVertical, PackageCheck, PackageOpen, PackagePlus, PencilLine, Tablet, Undo2 } from 'lucide-react';
import { navigate, useQuery } from '../../../lib/router';
import { useRealtime, useTenant } from '../../../lib/tenant';
import { rpc } from '../../../lib/api';
import { dateTime, STATUS_LABEL, unitName } from '../../../lib/format';
import { listPackages, loadStorage, loadUnits, PackageRow, StorageLoc, UnitRow } from '../../../lib/packages';
import { Alert, Badge, Button, Empty, Field, Input, Modal, Select, Spinner, toast } from '../../../components/ui';
import { noticeNow } from '../../../components/NoticeStatus';
import { DeskAction, DeskActions, EmptyState, matches, NoResults, PageHead, Panel, SearchBox } from '../../../components/desk';
import { Related } from '../../../ops/Related';
import { usePrime } from '../../prime/context';
import { CarrierLogo } from '../../../components/CarrierLogo';
import { ReceiveForm } from './ReceiveForm';
import { BatchIcon, BatchReceive, batchToReopen, RecentBatches } from './BatchReceive';
import { PickupModal, type PickupStart } from './PickupFlow';
import { PackageTrackingModal } from '../PackageTrackingModal';
import { isLate, LateLine, NoticeModal, ReopenModal, useNotices } from '../PackageNotice';
import { ReceiptModal } from '../Receipt';

const EtaDesk = React.lazy(() => import('../../../ops/e75/encomendas').then((m) => ({ default: m.EtaDesk }), () => ({ default: () => null })));

/**
 * Encomendas na portaria e no painel do síndico: três ações grandes (receber, entregar, receber em lote) que abrem o passo a
 * passo em pop-up, e embaixo a lista do que aguarda retirada. Histórico fica numa aba à parte.
 * `totem` = balcão da equipe logada: mesmos fluxos, botões maiores, sem histórico.
 */
export function PortariaPage({ totem = false }: { totem?: boolean }) {
  const t = useTenant();
  const prime = usePrime(), aba = useQuery('aba'), old = useQuery('antigas') === '1';
  const [view, setView] = useState<'aguardando' | 'historico'>('aguardando');
  const [units, setUnits] = useState<UnitRow[] | null>(null);
  const [storage, setStorage] = useState<StorageLoc[]>([]);
  const [pending, setPending] = useState<PackageRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receive, setReceive] = useState(aba === 'receber');
  const [batch, setBatch] = useState(aba === 'lote');
  const [batchOpen, setBatchOpen] = useState<string | null>(batchToReopen);
  const [pickup, setPickup] = useState<PickupStart | null>(aba === 'entregar' ? {} : null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [confirmPre, setConfirmPre] = useState<PackageRow | null>(null);
  const [actions, setActions] = useState<PackageRow | null>(null);
  const [tracking, setTracking] = useState<PackageRow | null>(null);
  // Administração: editar o registro, avisar as paradas há 72 h ou mais e reabrir exceção.
  const manager = !totem && t.link.role === 'admin';
  const [editing, setEditing] = useState<PackageRow | null>(null);
  const [notice, setNotice] = useState<PackageRow | null>(null);
  const [reopen, setReopen] = useState<PackageRow | null>(null);
  const [only, setOnly] = useState<'' | 'late' | 'refused'>(old ? 'late' : '');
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
  // Endereço mudou com a tela aberta (menu, voltar, avançar): abre o passo a passo pedido. Nada é registrado por abrir.
  useEffect(() => { if (aba === 'receber') setReceive(true); else if (aba === 'lote') setBatch(true); else if (aba === 'entregar') setPickup((p) => p || {}); }, [aba]);
  useEffect(() => { setOnly(old ? 'late' : ''); }, [old]);

  const pre = (pending || []).filter((p) => p.status === 'PRE_REGISTRADA');
  const waiting = (pending || []).filter((p) => p.status !== 'PRE_REGISTRADA');
  const late = manager ? waiting.filter((p) => (isLate(p) || !!notices.map[p.id]) && !flags[p.id]?.rejected_at) : [];
  const refused = waiting.filter((p) => flags[p.id]?.rejected_at);
  const base = only === 'late' && manager ? late : only === 'refused' && refused.length ? refused : waiting;
  // Recusadas pelo morador primeiro (precisam de devolução).
  const filtered = base.filter((p) => matches(search, unitName(p.unit_block, p.unit_label, t.unitLabels), `${p.unit_block || ''}${p.unit_label || ''}`, p.tracking_code, p.recipient_name))
    .slice().sort((a, b) => Number(!!flags[b.id]?.rejected_at) - Number(!!flags[a.id]?.rejected_at));
  const noUnits = units?.length === 0, home = `/c/${t.tenant.slug}`;
  const filters: ['' | 'late' | 'refused', string][] = [['', `Todas (${waiting.length})`], ...(refused.length ? [['refused', `Recusadas (${refused.length})`] as ['refused', string]] : []), ...(manager && late.length ? [['late', `Há 72 h ou mais (${late.length})`] as ['late', string]] : [])];
  const clear = () => { setSearch(''); setOnly(''); };
  const waitingList = !pending ? <Spinner /> : !filtered.length
    ? (search || only ? <NoResults text="Tente outra unidade, rastreio ou nome." onClear={clear} /> : <EmptyState icon={PackageOpen} title="Nada aguardando retirada" text="As encomendas recebidas aparecem aqui até a retirada." />) : <>
      <div className="dk-cols" aria-hidden><span>Encomenda</span><span>Destinatário</span><span>Recebida em</span><span>Local</span><span className="dk-end">Ações</span></div>
      <ul className="dk-rows" aria-label="Aguardando retirada">{filtered.map((p) => { const f = flags[p.id], [day, time] = dateTime(p.received_at, t.tenant.timezone).split(', '), unit = unitName(p.unit_block, p.unit_label, t.unitLabels); return (
        <li key={p.id} className="dk-row" data-rejected={!!f?.rejected_at || undefined}>
          <div className="dk-parcel"><CarrierLogo name={p.carrier} /><div className="dk-who"><span className="dk-name">{p.carrier}</span><span className="dk-small">{p.tracking_code || 'sem rastreio'}</span></div></div>
          <div className="dk-to"><span className="dk-name">{unit}</span>{p.recipient_name && <span className="dk-small">{p.recipient_name}</span>}{f?.unidentified_reason && <Badge tone="warning">Morador não identificado</Badge>}</div>
          <p className="dk-time"><i>Recebida</i> <span>{day}</span>{time && <><i>às</i> <span className="dk-small">{time}</span></>}</p>
          <p className="dk-where">{p.storage_code ? <span><MapPin aria-hidden />{p.storage_code}</span> : <span className="dk-none">Sem local</span>}</p>
          <div className="dk-end">
            {f?.rejected_at ? <Button variant="danger" onClick={() => setRejected(p)}><Undo2 className="w-4 h-4" aria-hidden /> Resolver recusa</Button> : <Button variant="secondary" aria-label={`Entregar encomenda de ${unit}`} onClick={() => setPickup({ pkg: p })}>Entregar</Button>}
            <Button variant="ghost" className="px-2" aria-label={`Mais ações de ${unit}`} onClick={() => setActions(p)}><MoreVertical className="w-5 h-5" aria-hidden /></Button>
          </div>
          {f?.rejected_at && <p className="dk-refused">🚫 Recusada pelo morador: {REJECTION_TEXT[f.rejection_reason || 'other']}{f.rejection_note ? ` — ${f.rejection_note}` : ''}.</p>}
          {manager && !f?.rejected_at && (isLate(p) || notices.map[p.id]) && <div className="dk-late"><LateLine p={p} state={notices.map[p.id]} known={notices.known} onRetry={notices.reload} onSend={() => setNotice(p)} /></div>}
        </li>); })}</ul>
    </>;

  return (
    <div className="dk-page" data-totem={totem || undefined}>
      <PageHead title={totem ? 'Totem da portaria' : 'Encomendas'} sub={totem ? 'Balcão da equipe: receba e entregue por aqui.' : 'Receba, entregue e acompanhe o que aguarda retirada.'}
        actions={totem ? <Button variant="secondary" onClick={() => navigate(`${home}/portaria`)}><ArrowLeft className="w-4 h-4" aria-hidden /> Voltar às encomendas</Button>
          : <Button variant="secondary" onClick={() => navigate(`${home}/totem-equipe`)}><Tablet className="w-4 h-4" aria-hidden /> Abrir totem</Button>} />
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => { setError(null); void refresh(); }}>Tentar novamente</button></Alert>}
      {noUnits && <Alert tone="warning">Nenhuma unidade cadastrada ainda. O administrador cadastra em “Unidades e moradores”.</Alert>}
      <DeskActions tour="portaria-abas">
        <DeskAction lead icon={PackagePlus} title="Receber encomenda" name="Receber encomenda" hint="Passo a passo com foto" disabled={!units || noUnits} onClick={() => setReceive(true)} />
        <DeskAction icon={PackageCheck} title="Entregar ao morador" name="Entregar ao morador" hint="QR, assinatura e comprovante" onClick={() => setPickup({})} />
        <DeskAction icon={BatchIcon} tone="amber" title="Receber várias de uma vez" name="Receber várias de uma vez (fotos)" hint="Em lote, por fotos" disabled={!units || noUnits} onClick={() => setBatch(true)} />
      </DeskActions>
      {prime?.invites}
      <RecentBatches version={String(batch || batchOpen)} onOpen={setBatchOpen} />
      {t.hasModule('pickup_eta') && <React.Suspense fallback={null}><EtaDesk /></React.Suspense>}
      {!totem && pre.length > 0 && (
        <Panel title="Deixadas no totem: confira antes de avisar" count={pre.length} className="dk-alert">
          <ul className="dk-rows">{pre.map((p) => (
            <li key={p.id} className="dk-line">
              <div><p className="font-semibold">{p.unit_label ? unitName(p.unit_block, p.unit_label, t.unitLabels) : 'unidade não informada'}</p><p className="text-sm text-muted">{[p.carrier, p.tracking_code || 'sem rastreio', p.courier_name].filter(Boolean).join(' · ')}</p></div>
              <Button variant="secondary" onClick={() => setConfirmPre(p)}>Conferir</Button>
            </li>))}</ul>
        </Panel>
      )}

      <section className="dk-panel dk-parcels" aria-label={totem ? 'Aguardando retirada' : 'Listas de encomendas'} data-tour={view === 'aguardando' ? 'aguardando-lista' : undefined}>
        <div className="dk-bar">
          {totem ? <h2>Aguardando retirada <span className="dk-count">{waiting.length}</span></h2> : (
            <div role="tablist" aria-label="Listas de encomendas" className="dk-tabs">
              <button type="button" role="tab" aria-selected={view === 'aguardando'} onClick={() => setView('aguardando')}>Aguardando retirada <span className="dk-count" data-loading={!pending || undefined}>{waiting.length}</span></button>
              <button type="button" role="tab" aria-selected={view === 'historico'} onClick={() => setView('historico')} data-tour="historico-busca">Histórico</button>
            </div>
          )}
          {view === 'aguardando' && <div className="dk-tools"><SearchBox label="Buscar por unidade, rastreio ou nome" value={search} onChange={setSearch} /></div>}
        </div>
        {view === 'historico' ? <HistorySearch onReceipt={setReceipt} version={historyVersion} onEdit={manager ? setTracking : undefined} onReopen={manager ? setReopen : undefined} /> : <>
          {filters.length > 1 && <div className="dk-pad"><div className="dk-seg" role="group" aria-label="Filtrar a lista">{filters.map(([k, l]) => <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)}>{l}</button>)}</div></div>}
          {waitingList}
        </>}
      </section>
      {view === 'aguardando' && <KeywordsCard />}
      {!totem && <Related keys={['contestacoes', 'inventario', 'avisos-falhos', 'balcao', 'ajuda-humana']} />}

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
      {notice && <NoticeModal pkg={notice} state={notices.map[notice.id]} known={notices.known} onRefresh={notices.reload} onClose={() => setNotice(null)} onDone={(message) => { setNotice(null); toast.success(message); void notices.reload(); }} />}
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
    <section className="dk-panel" role="region" aria-label="Palavras-chave dos moradores">
      <div className="dk-bar"><h2>Palavras-chave dos moradores <span className="dk-count">{rows.length}</span></h2></div>
      <ul className="dk-rows">{rows.map((k) => (
        <li key={k.id} className="dk-line">
          <div>
            <p><strong>{unitName(k.unit_block, k.unit_label, t.unitLabels)}</strong>{k.created_by_name ? ` · ${k.created_by_name}` : ''}{k.carrier ? ` · ${k.carrier}` : ''}</p>
            <p className="text-xl font-bold tracking-wide text-secondary">{k.keyword}</p>
            {(k.recipient_name || k.note || k.valid_until || k.expires_at) && <p className="text-sm text-muted">{[k.recipient_name && `Para ${k.recipient_name}`, k.note,
              k.expires_at ? `até ${dateTime(k.expires_at, t.tenant.timezone)}` : k.valid_until && `até ${k.valid_until.split('-').reverse().join('/')}`].filter(Boolean).join(' · ')}</p>}
          </div>
          <Button variant="secondary" loading={busy === k.id} onClick={() => use(k)}>Marcar como utilizada</Button>
        </li>))}</ul>
    </section>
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
    <div data-tour="historico-busca">
      <form onSubmit={run} className="dk-pad flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-52"><Field label="Histórico completo"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rastreio, unidade ou nome" /></Field></div>
        <Button type="submit" variant="secondary">Buscar</Button>
      </form>
      {!rows ? <p className="dk-pad text-sm text-muted">Busque uma encomenda para ver a situação, a foto e o comprovante.</p> : rows.length === 0 ? <Empty title="Nada encontrado" /> : (
        <ul className="dk-rows">{rows.map((p) => (
          <li key={p.id} className="dk-line">
            <div><p className="font-semibold">{unitName(p.unit_block, p.unit_label, t.unitLabels)}{p.recipient_name ? ` · ${p.recipient_name}` : ''}</p>
              <p className="text-sm text-muted">{p.carrier} · {p.tracking_code || '—'} · {dateTime(p.received_at, t.tenant.timezone)}</p></div>
            <span className="dk-end">
              <Badge tone={p.status === 'RETIRADA' ? 'success' : ['CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA'].includes(p.status) ? 'danger' : 'warning'}>{STATUS_LABEL[p.status]}</Badge>
              {p.status === 'RETIRADA' && <Button variant="ghost" className="px-3" onClick={() => onReceipt(p.id)}><FileText className="w-4 h-4" aria-hidden />Comprovante</Button>}
              {onEdit && <Button variant="ghost" className="px-3" onClick={() => onEdit(p)}>Foto e rastreio</Button>}
              {onReopen && ['CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA'].includes(p.status) && <Button variant="secondary" className="px-3" onClick={() => onReopen(p)}>Reabrir</Button>}
            </span>
          </li>))}</ul>
      )}
    </div>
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
      toast.success(r.redirected ? `Encomenda enviada para ${r.unit || 'a unidade escolhida'}. ${await noticeNow(t.tenant.id, pkg.id, t.tenant.timezone)}` : 'Recusa desfeita. A encomenda voltou a aguardar retirada.');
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
