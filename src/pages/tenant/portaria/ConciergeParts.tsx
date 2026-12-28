import React, { useCallback, useEffect, useState } from 'react';
import { Camera, DoorClosed, DoorOpen, Download, History, NotebookPen, Phone, Plus, Search, ShieldBan, ShieldCheck, Unplug } from 'lucide-react';
import { newKey, rpc } from '../../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../../lib/tenant';
import { dateTime, unitName } from '../../../lib/format';
import { loadUnits, type UnitRow } from '../../../lib/packages';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, toast, useAction } from '../../../components/ui';
import { ConfirmDialog, EmptyState, matches, NoResults, Note, PageHead, Panel, SearchBox } from '../../../components/desk';

export const KIND: Record<string, string> = { visita: 'Visita', prestador: 'Prestador de serviço', entrega: 'Entregador', outro: 'Outro' };

export function useActiveUnits() {
  const t = useTenant();
  const [units, setUnits] = useState<UnitRow[] | null>(null);
  useEffect(() => { loadUnits(t.tenant.id).then((u) => setUnits(u.filter((x) => x.active))).catch(() => setUnits([])); }, [t.tenant.id]);
  return units;
}

/**
 * Entrada sem convite (versão completa): busca o cadastro (visitante frequente, prestador ou entregador de Encomendas)
 * para não duplicar a pessoa; bloqueado não entra e a tentativa fica registrada. Não aciona portão.
 */
export const CHANNEL: Record<string, string> = { interfone: 'Interfone', app: 'App do morador', whatsapp: 'WhatsApp', telefone: 'Telefone',
  presencial: 'Morador na portaria', lista: 'Lista autorizada' };
/** Placa no formato do banco (AAA1A23 ou AAA1234): só letras e números, maiúsculas. */
export const normPlate = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);

export function EntryModal({ onClose, onDone, kind: startKind = 'visita', unit: startUnit = '' }: { onClose: () => void; onDone: (r: any) => void; kind?: string; unit?: string }) {
  const t = useTenant();
  const units = useActiveUnits();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [couriers, setCouriers] = useState<any[]>([]);
  const [pick, setPick] = useState<any | null>(null);
  const [f, setF] = useState({ unit: startUnit, name: '', kind: startKind, doc: '', company: '', by: '', reason: '', notes: '', courier: '', plate: '', channel: 'interfone' });
  const [key] = useState(newKey);
  const [more, setMore] = useState(false);
  const { busy, run } = useAction();
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); setCouriers([]); return; }
    const id = setTimeout(() => {
      rpc<any[]>('visitor_profile_search', { p_tenant: t.tenant.id, p_query: q }).then(setFound).catch(() => setFound([]));
      if (f.kind === 'entrega') rpc<any[]>('courier_search', { p_tenant: t.tenant.id, p_query: q }).then(setCouriers).catch(() => setCouriers([]));
    }, 250);
    return () => clearTimeout(id);
  }, [q, f.kind, t.tenant.id]);
  const choose = (p: any) => { setPick(p); setMore((x) => x || !!(p.document_last4 || p.company)); setF((x) => ({ ...x, name: p.full_name, kind: p.kind || x.kind, doc: p.document_last4 || '', company: p.company || '', courier: p.courier_id || '' })); };
  const chooseCourier = (c: any) => { setPick({ courier: true, full_name: c.full_name }); setMore((x) => x || !!c.carrier_default); setF((x) => ({ ...x, name: c.full_name, kind: 'entrega', courier: c.id, company: c.carrier_default || '' })); };
  const call = (confirmDistinct: boolean) => rpc<any>('visitor_entry', { p_tenant: t.tenant.id, p_idempotency_key: key, p_unit: f.unit, p_name: f.name, p_kind: f.kind,
    p_authorized_by: f.by, p_reason: f.reason || null, p_profile: pick && !pick.courier ? pick.id : null, p_document_last4: f.doc || null,
    p_company: f.company || null, p_notes: f.notes || null, p_courier: f.courier || null, p_confirm_distinct: confirmDistinct,
    p_vehicle_plate: f.plate || null, p_channel: f.channel });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      let r;
      try { r = await call(false); } catch (err: any) {
        if (!/pessoa bloqueada com este nome/.test(err?.message || '') || !confirm('Há uma pessoa BLOQUEADA com este nome. Você conferiu o documento e é outra pessoa?')) throw err;
        r = await call(true);
      }
      if (r.denied) toast.error(`Entrada NÃO autorizada: ${r.visitor_name} está bloqueado(a). Motivo: ${r.reason}`);
      else toast.success(`Entrada de ${r.visitor_name} registrada.`);
      onDone(r);
    });
  };
  return (
    <Modal title="Registrar entrada" onClose={onClose}>
      {!units ? <Spinner /> : (
        <form className="space-y-3" onSubmit={submit}>
          {f.kind === 'entrega' && <Note icon={DoorOpen} tone="blue"><strong>Vai entrar no condomínio?</strong> Registre aqui. Se só deixou o pacote na guarita, use Encomendas.</Note>}
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Tipo"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Unidade"><Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} required>
              <option value="">Selecione</option>{units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}</Select></Field>
          </div>
          <label className="relative block">
            <span className="sr-only">Buscar cadastro</span>
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
            <Input className="pl-9" placeholder={f.kind === 'entrega' ? 'Buscar entregador (nome ou CPF)' : 'Buscar cadastro (nome ou empresa)'} value={q} onChange={(e) => { setQ(e.target.value); setPick(null); }} />
          </label>
          {(found.length > 0 || couriers.length > 0) && !pick && (
            <ul className="rounded-xl border border-line divide-y divide-line max-h-48 overflow-y-auto text-sm" aria-label="Cadastros encontrados">
              {couriers.map((c) => <li key={`c${c.id}`}><button type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2" onClick={() => chooseCourier(c)}>
                {c.full_name} <span className="text-muted">· entregador{c.carrier_default ? ` · ${c.carrier_default}` : ''}{c.document_hint ? ` · CPF ${c.document_hint}` : ''}</span></button></li>)}
              {found.map((p) => <li key={p.id}><button type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2" onClick={() => choose(p)}>
                {p.full_name} {p.blocked && <Badge tone="danger">Bloqueado</Badge>} <span className="text-muted">· {KIND[p.kind]}{p.company ? ` · ${p.company}` : ''} · {p.visits} visita(s)</span></button></li>)}
            </ul>
          )}
          {pick?.blocked && <Alert tone="danger">Pessoa bloqueada: {pick.blocked_reason}. Se registrar, a entrada fica como negada.</Alert>}
          <Field label="Nome"><Input value={f.name} onChange={(e) => { setF({ ...f, name: e.target.value }); setPick(null); }} minLength={2} required autoComplete="off" /></Field>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Quem autorizou" hint="Ex.: Marina (moradora), síndico."><Input value={f.by} onChange={(e) => setF({ ...f, by: e.target.value })} minLength={2} required /></Field>
            <Field label="Como autorizou"><Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
              {Object.entries(CHANNEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          </div>
          <details open={more} onToggle={(e) => setMore(e.currentTarget.open)} className="space-y-3">
            <summary className="cursor-pointer min-h-11 content-center text-sm font-semibold">Documento, empresa, placa e observação (opcional)</summary>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Documento (4 últimos)"><Input value={f.doc} onChange={(e) => setF({ ...f, doc: e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(-4) })} maxLength={4} inputMode="numeric" /></Field>
              <Field label="Empresa (opcional)"><Input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} maxLength={80} /></Field>
              <Field label="Placa do veículo (opcional)" hint="AAA1A23 ou AAA1234">
                <Input value={f.plate} onChange={(e) => setF({ ...f, plate: normPlate(e.target.value) })} maxLength={8} autoComplete="off" /></Field>
              <Field label="Observação (opcional)"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={300} /></Field>
            </div>
          </details>
          <Note icon={ShieldCheck}>Confirme a autorização com a unidade. O registro não abre portão nem fechadura.</Note>
          <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Registrar entrada</Button></div>
        </form>
      )}
    </Modal>
  );
}

/** Entrega: marca as encomendas já recebidas pelo fluxo de Encomendas que vieram com este entregador (sem duplicar). */
export function LinkParcelsModal({ visit, onClose }: { visit: { id: string; visitor_name: string }; onClose: () => void }) {
  const t = useTenant();
  const [list, setList] = useState<any[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const { busy, run } = useAction();
  useEffect(() => { rpc<any[]>('visit_parcel_candidates', { p_tenant: t.tenant.id, p_visit: visit.id }).then((l) => { setList(l); setSel(new Set(l.filter((x) => x.linked).map((x) => x.id))); }).catch((e) => { toast.error(e.message); setList([]); }); }, [t.tenant.id, visit.id]);
  const save = () => run(async () => {
    const r = await rpc<any>('visit_link_parcels', { p_tenant: t.tenant.id, p_visit: visit.id, p_packages: [...sel] });
    toast.success(`${r.linked} encomenda(s) vinculada(s) à entrega.`); onClose();
  });
  return (
    <Modal title={`Encomendas de ${visit.visitor_name}`} onClose={onClose}>
      {!list ? <Spinner /> : list.length === 0 ? <Empty title="Nenhuma encomenda no período">Registre o recebimento em Encomendas; depois volte aqui para vincular.</Empty> : (
        <div className="space-y-3">
          <p className="text-sm text-muted">Encomendas recebidas perto do horário desta entrega. Marque as que este entregador trouxe.</p>
          <ul className="divide-y divide-line text-sm">{list.map((p) => (
            <li key={p.id}><label className="flex items-center gap-2 py-2 min-h-11">
              <input type="checkbox" checked={sel.has(p.id)} disabled={p.linked} onChange={(e) => setSel((s) => { const n = new Set(s); e.target.checked ? n.add(p.id) : n.delete(p.id); return n; })} />
              <span>{p.carrier}{p.tracking_code ? ` · ${p.tracking_code}` : ''} · {p.unit || 'sem unidade'} · {dateTime(p.received_at, t.tenant.timezone)}</span>
            </label></li>))}</ul>
          <Button onClick={() => void save()} loading={busy} className="w-full">Vincular</Button>
        </div>
      )}
    </Modal>
  );
}

export const CATEGORY: Record<string, string> = { seguranca: 'Segurança', manutencao: 'Manutenção', convivencia: 'Convivência', acesso: 'Acesso', encomenda: 'Encomenda', recado: 'Recado', outro: 'Outro' };
const SEVERITY: Record<string, ['neutral' | 'warning' | 'danger', string]> = { baixa: ['neutral', 'Baixa'], media: ['warning', 'Média'], alta: ['danger', 'Alta'] };

/** Ocorrências da portaria. `start` abre o formulário (atalho da Central); abrir não registra nada. */
export function IncidentsTab({ start = false }: { start?: boolean }) {
  const t = useTenant();
  const [status, setStatus] = useState<'aberta' | ''>('aberta');
  const [list, setList] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState(start);
  const [q, setQ] = useState('');
  const [closing, setClosing] = useState<any | null>(null);
  const load = useCallback(() => rpc<any[]>('incident_list', { p_tenant: t.tenant.id, p_status: status || null }).then((l) => { setList(l); setError(null); }).catch((e) => setError(e.message)), [t.tenant.id, status]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (start) setCreate(true); }, [start]);
  if (!t.hasModule('incident')) return <Alert tone="warning">O módulo Ocorrências não está contratado neste condomínio.</Alert>;
  const shown = (list || []).filter((i) => matches(q, i.title, i.unit, i.description, CATEGORY[i.category]));
  return (
    <>
      <PageHead title="Ocorrências" sub="Registre e acompanhe o que precisa de atenção." actions={<Button onClick={() => setCreate(true)}><Plus className="w-4 h-4" aria-hidden /> Nova ocorrência</Button>} />
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      <Panel title="Registros" count={list ? (shown.length === list.length ? list.length : `${shown.length} de ${list.length}`) : undefined}
        tools={<><SearchBox label="Buscar ocorrência" value={q} onChange={setQ} />
          <div role="group" aria-label="Mostrar" className="dk-seg">{([['aberta', 'Abertas'], ['', 'Todas']] as const).map(([k, l]) => <button key={l} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}</div></>}>
        {!list && !error ? <Spinner /> : list && (list.length === 0 ? <EmptyState icon={NotebookPen} title="Nenhuma ocorrência" text={status ? 'Nenhuma ocorrência aberta.' : 'Nada registrado ainda.'} />
          : !shown.length ? <NoResults text="Tente outro título, unidade ou categoria." onClear={() => setQ('')} /> : (
          <ul className="dk-rows">{shown.map((i) => (
            <li key={i.id} className="dk-item">
              <div><h3>{i.title}</h3><span className="dk-tags"><Badge tone={SEVERITY[i.severity][0]}>Gravidade {SEVERITY[i.severity][1].toLowerCase()}</Badge><Badge>{CATEGORY[i.category]}</Badge>{i.status !== 'aberta' && <Badge tone="success">Encerrada</Badge>}</span></div>
              <div className="dk-lines"><p>{i.unit ? `${i.unit} · ` : ''}{dateTime(i.created_at, t.tenant.timezone)}{i.created_by_name ? ` · ${i.created_by_name}` : ''}</p>
                {i.description && <p className="whitespace-pre-wrap">{i.description}</p>}
                {i.resolution && <p>Encerrada: {i.resolution}</p>}</div>
              <div className="dk-end">{i.status === 'aberta' && <Button variant="secondary" aria-label={`Encerrar: ${i.title}`} onClick={() => setClosing(i)}>Encerrar</Button>}</div>
            </li>))}</ul>
        ))}
      </Panel>
      {create && <IncidentModal onClose={() => setCreate(false)} onDone={() => { setCreate(false); void load(); }} />}
      {closing && <CloseIncident incident={closing} onClose={() => setClosing(null)} onDone={() => { setClosing(null); void load(); }} />}
    </>
  );
}

function IncidentModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const units = useActiveUnits();
  const [f, setF] = useState({ category: 'recado', severity: 'baixa', title: '', description: '', unit: '' });
  const [key] = useState(newKey);
  const { busy, run } = useAction();
  return (
    <Modal title="Nova ocorrência" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        await rpc('incident_create', { p_tenant: t.tenant.id, p_idempotency_key: key, p_category: f.category, p_title: f.title, p_description: f.description || null,
          p_severity: f.severity, p_unit: f.unit || null }); onDone(); }, 'Ocorrência registrada.'); }}>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Categoria"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Gravidade" hint="Alta avisa a administração."><Select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>{Object.entries(SEVERITY).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}</Select></Field>
        </div>
        <Field label="Título"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} minLength={3} maxLength={120} required /></Field>
        <Field label="Descrição (opcional)"><textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={2000} rows={4}
          className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary" /></Field>
        <Field label="Unidade (opcional)"><Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>
          <option value="">Nenhuma</option>{(units || []).map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}</Select></Field>
        <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Registrar</Button></div>
      </form>
    </Modal>
  );
}

function CloseIncident({ incident, onClose, onDone }: { incident: any; onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const [text, setText] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title={`Encerrar: ${incident.title}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { await rpc('incident_close', { p_tenant: t.tenant.id, p_incident: incident.id, p_resolution: text }); onDone(); }, 'Ocorrência encerrada.'); }}>
        <Field label="Como foi resolvida"><Input value={text} onChange={(e) => setText(e.target.value)} minLength={3} maxLength={1000} required /></Field>
        <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Encerrar</Button></div>
      </form>
    </Modal>
  );
}

const TL: Record<string, [string, 'neutral' | 'success' | 'warning' | 'danger' | 'accent']> = {
  parcel_received: ['Encomenda recebida', 'accent'], parcel_picked_up: ['Encomenda entregue', 'success'], visit_in: ['Entrada', 'success'],
  visit_out: ['Saída', 'neutral'], visit_denied: ['Entrada negada', 'danger'], incident: ['Ocorrência', 'warning'],
};

/** Histórico de acessos: encomendas, visitas e ocorrências do condomínio em ordem, por período e unidade. */
/** CSV para planilha (separador ";", BOM UTF-8). Célula que começa com = + - @ vira texto (evita fórmula injetada). */
export function toCsv(rows: any[], tz: string) {
  const cell = (v: unknown) => { let x = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return `"${x.replace(/"/g, '""')}"`; };
  const head = ['Data e hora', 'Tipo', 'Unidade', 'Título', 'Detalhe', 'Registrado por'];
  return '\ufeff' + [head, ...rows.map((e) => [dateTime(e.at, tz), TL[e.type]?.[0] || e.type, e.unit, e.title, e.detail, e.by])]
    .map((r) => r.map(cell).join(';')).join('\r\n');
}
function downloadCsv(rows: any[], tz: string, name: string) {
  const url = URL.createObjectURL(new Blob([toCsv(rows, tz)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Lista restrita (quem aprova cadastros): ver bloqueados, liberar, e bloquear um cadastro encontrado na busca.
 * Motivo obrigatório; tudo auditado no banco. A entrada de bloqueado fica registrada como negada.
 */
export function BlockedTab() {
  const t = useTenant();
  const [list, setList] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [target, setTarget] = useState<{ id: string; name: string; blocked: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  const load = useCallback(() => rpc<any[]>('visitor_blocked_list', { p_tenant: t.tenant.id }).then((l) => { setList(l); setError(null); }).catch((e) => setError(e.message)), [t.tenant.id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const id = setTimeout(() => rpc<any[]>('visitor_profile_search', { p_tenant: t.tenant.id, p_query: q }).then(setFound).catch(() => setFound([])), 250);
    return () => clearTimeout(id);
  }, [q, t.tenant.id]);
  return (
    <>
      <Panel title="Bloquear uma pessoa" tools={<SearchBox label="Buscar cadastro para bloquear" placeholder="Buscar cadastro de visitante para bloquear" value={q} onChange={setQ} />}>
        {found.filter((p) => !p.blocked).length > 0 && (
          <ul className="dk-rows" aria-label="Cadastros encontrados">{found.filter((p) => !p.blocked).map((p) => (
            <li key={p.id} className="dk-line"><span><strong>{p.full_name}</strong> <span className="text-muted">· {KIND[p.kind]}{p.company ? ` · ${p.company}` : ''}</span></span>
              <Button variant="secondary" aria-label={`Bloquear ${p.full_name}`} onClick={() => { setTarget({ id: p.id, name: p.full_name, blocked: true }); setReason(''); }}>Bloquear</Button></li>))}</ul>
        )}
      </Panel>
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      {!list && !error ? <Spinner /> : list && (
        <Panel title="Bloqueadas" count={list.length}>{list.length === 0 ? <EmptyState icon={ShieldBan} title="Ninguém bloqueado" /> : (
          <ul className="dk-rows" aria-label="Pessoas bloqueadas">{list.map((p) => (
            <li key={p.id} className="dk-line">
              <div><p className="font-semibold">{p.full_name} <Badge tone="danger">Bloqueado</Badge></p>
                <p className="text-sm text-muted">{p.blocked_reason}{p.blocked_at ? ` · ${dateTime(p.blocked_at, t.tenant.timezone)}` : ''}{p.blocked_by_name ? ` · por ${p.blocked_by_name}` : ''}</p></div>
              <Button variant="ghost" aria-label={`Liberar ${p.full_name}`} onClick={() => { setTarget({ id: p.id, name: p.full_name, blocked: false }); setReason(''); }}>Liberar</Button>
            </li>))}</ul>)}</Panel>
      )}
      {target && (
        <Modal title={target.blocked ? `Bloquear ${target.name}` : `Liberar ${target.name}`} onClose={() => setTarget(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => {
            await rpc('visitor_profile_block', { p_tenant: t.tenant.id, p_profile: target.id, p_blocked: target.blocked, p_reason: reason });
            setTarget(null); setQ(''); await load(); }, target.blocked ? 'Cadastro bloqueado.' : 'Cadastro liberado.'); }}>
            <Field label="Motivo" hint="Obrigatório (mín. 5 caracteres). Fica registrado na auditoria."><Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required /></Field>
            {target.blocked && <p className="text-xs text-muted">A portaria não registra entrada desta pessoa: a tentativa fica como negada no histórico. O morador não vê o motivo.</p>}
            <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">{target.blocked ? 'Bloquear' : 'Liberar'}</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function HistoryTab() {
  const t = useTenant();
  const units = useActiveUnits();
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const [f, setF] = useState({ unit: '', from: day(new Date(Date.now() - 7 * 86400_000)), to: day(new Date()), type: '' });
  const [list, setList] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => rpc<any[]>('portaria_timeline', { p_tenant: t.tenant.id, p_unit: f.unit || null,
    p_from: new Date(`${f.from}T00:00:00`).toISOString(), p_to: new Date(`${f.to}T23:59:59`).toISOString(), p_limit: 1000,
    p_types: f.type ? [f.type] : null })
    .then((l) => { setList(l); setError(null); }).catch((e) => setError(e.message)), [t.tenant.id, f]);
  useEffect(() => { void load(); }, [load]);
  const reset = () => setF({ unit: '', from: day(new Date(Date.now() - 7 * 86400_000)), to: day(new Date()), type: '' });
  return (
    <>
      <PageHead title="Histórico de acessos" sub="Entradas, saídas, encomendas e ocorrências por unidade e período."
        actions={!!list?.length && <Button variant="secondary" onClick={() => downloadCsv(list, t.tenant.timezone, `historico-portaria-${f.from}-a-${f.to}.csv`)}><Download className="w-4 h-4" aria-hidden /> Exportar CSV ({list.length})</Button>} />
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      <Panel title="Registros" count={list?.length}>
        <div className="dk-filters">
          <Field label="Tipo"><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            <option value="">Todos</option>{Object.entries(TL).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Unidade"><Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>
            <option value="">Todas</option>{(units || []).map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}</Select></Field>
          <Field label="De"><Input type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Até"><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        {!list && !error ? <Spinner /> : list && (list.length === 0 ? <EmptyState icon={History} title="Nada no período" text="Escolha outra unidade, tipo ou data." action={<Button variant="secondary" onClick={reset}>Limpar filtros</Button>} /> : (
          <ol className="dk-rows" aria-label="Histórico de acessos">{list.map((e, i) => (
            <li key={`${e.type}${e.id}${i}`} className="dk-line">
              <div><p className="font-semibold">{e.title}</p>
                <p className="text-sm text-muted">{[e.unit, e.detail, e.parcels && `${e.parcels} encomenda(s)`, e.by && `por ${e.by}`].filter(Boolean).join(' · ')}</p></div>
              <span className="dk-end"><Badge tone={TL[e.type]?.[1]}>{TL[e.type]?.[0] || e.type}</Badge><time className="text-sm text-muted tabular-nums">{dateTime(e.at, t.tenant.timezone)}</time></span>
            </li>))}</ol>
        ))}
        {list && list.length >= 1000 && <p className="dk-pad text-sm text-muted">Mostrando os 1.000 registros mais recentes do período. Reduza o período para ver os demais.</p>}
      </Panel>
    </>
  );
}

const AP_ICON: Record<string, React.ElementType> = { portao_pedestre: DoorOpen, portao_veiculos: DoorClosed, porta: DoorClosed, cancela: DoorClosed, camera: Camera, interfone: Phone };
const AP_KIND: Record<string, string> = { portao_pedestre: 'Portão de pedestres', portao_veiculos: 'Portão de veículos', porta: 'Porta', cancela: 'Cancela', camera: 'Câmera', interfone: 'Interfone' };
const AP_STATUS: Record<string, [string, 'neutral' | 'warning' | 'success' | 'danger']> = {
  not_installed: ['Não instalado', 'neutral'], simulated: ['Simulado', 'warning'], pending_hardware: ['Aguardando homologação', 'warning'],
  homologated: ['Homologado', 'success'], offline: ['Offline', 'danger'],
};

/**
 * Pontos de acesso (portões, câmeras, interfones): só o cadastro e o estado REAL. Os botões de ação ficam visíveis e
 * desabilitados com o motivo, preparando a tela para P2 sem fingir que algo funciona.
 */
const HOMOLOG: Record<string, [string, 'neutral' | 'warning' | 'success' | 'danger']> = {
  simulated: ['Simulado', 'warning'], candidate: ['Pendente de testes', 'warning'], tested_lab: ['Compatível (bancada)', 'success'],
  tested_field: ['Homologado', 'success'], partial: ['Compatível parcialmente', 'warning'], unsupported: ['Incompatível', 'danger'],
};

/** Câmeras/NVR informadas pelo gateway local: estado medido no condomínio e homologação real (nunca "compatível" sem teste). */
function CameraInventory() {
  const t = useTenant();
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => { rpc<any[]>('camera_inventory', { p_tenant: t.tenant.id }).then(setList).catch(() => setList([])); }, [t.tenant.id]);
  if (!list || list.length === 0) return null;
  return (
    <Card className="space-y-2">
      <p className="font-semibold flex items-center gap-2"><Camera className="w-5 h-5" aria-hidden /> Câmeras encontradas pelo gateway ({list.length})</p>
      <ul className="divide-y divide-line text-sm" aria-label="Inventário de câmeras">{list.map((c) => (
        <li key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0"><span className="font-medium">{c.name}</span> <span className="text-muted">· {[c.vendor, c.model, c.firmware && `firmware ${c.firmware}`].filter(Boolean).join(' · ') || c.driver.toUpperCase()} · {c.gateway}</span></span>
          <span className="flex gap-1"><Badge tone={c.state === 'online' ? 'success' : 'danger'}>{c.state === 'online' ? 'Respondendo' : 'Sem resposta'}</Badge>
            <Badge tone={HOMOLOG[c.homologation]?.[1]}>{HOMOLOG[c.homologation]?.[0] || c.homologation}</Badge></span>
        </li>))}</ul>
      <p className="text-xs text-muted">Consulte a imagem de cada canal homologado na área Câmeras. Usuário e senha das câmeras ficam só no gateway do condomínio.</p>
    </Card>
  );
}

export function AccessPointsTab() {
  const t = useTenant();
  const [list, setList] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [drop, setDrop] = useState<any | null>(null);
  const { busy, run } = useAction();
  const load = useCallback(() => rpc<any[]>('access_points_list', { p_tenant: t.tenant.id }).then((l) => { setList(l); setError(null); }).catch((e) => setError(e.message)), [t.tenant.id]);
  useEffect(() => { void load(); }, [load]);
  useRefreshWhileVisible(load, 30000);
  const canEdit = t.can('settings');
  return (
    <>
      <PageHead title="Portões e câmeras" sub="Cadastro e situação dos pontos de acesso." actions={canEdit && <Button onClick={() => setEdit({ name: '', kind: 'portao_pedestre', location: '' })}><Plus className="w-4 h-4" aria-hidden /> Cadastrar ponto de acesso</Button>} />
      <Alert>A autorização manual não aciona portões. Consulte as imagens no módulo de vídeo.</Alert>
      <CameraInventory />
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      {!list && !error ? <Spinner /> : list && (list.length === 0 ? <Panel><EmptyState icon={DoorClosed} title="Nenhum ponto de acesso" text={canEdit ? 'Cadastre portões, câmeras e interfones do condomínio.' : 'O síndico cadastra portões, câmeras e interfones.'} /></Panel> : (
        <ul className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">{list.map((a) => {
          const Icon = AP_ICON[a.kind] || DoorClosed;
          return (
            <li key={a.id}><Card className="h-full space-y-3">
              <div className="flex items-start gap-3"><span className="dk-tile" data-tone={a.kind === 'camera' ? 'violet' : 'blue'} aria-hidden><Icon /></span>
                <div className="min-w-0"><p className="font-semibold break-words">{a.name}</p><p className="text-sm text-muted">{AP_KIND[a.kind]}{a.location ? ` · ${a.location}` : ''}</p></div></div>
              <p className="flex flex-wrap items-center gap-2 text-sm">{a.status === 'not_installed' && <Unplug className="w-4 h-4 text-muted" aria-hidden />}<Badge tone={AP_STATUS[a.status]?.[1]}>{AP_STATUS[a.status]?.[0] || a.status}</Badge></p>
              <div className="flex flex-wrap gap-2">
                {a.kind === 'camera' ? <Button variant="secondary" disabled title="Disponível após homologar o equipamento (P2)">Ver ao vivo</Button>
                  : a.kind === 'interfone' ? <Button variant="secondary" disabled title="Disponível após homologar o equipamento (P2)">Chamar</Button>
                  : <Button variant="secondary" disabled title="Disponível após homologar o equipamento (P2)">Abrir</Button>}
                {canEdit && <Button variant="ghost" aria-label={`Editar ${a.name}`} onClick={() => setEdit(a)}>Editar</Button>}
                {canEdit && <Button variant="ghost" aria-label={`Excluir ${a.name}`} onClick={() => setDrop(a)} disabled={busy}>Excluir</Button>}
              </div>
            </Card></li>
          );
        })}</ul>
      ))}
      {drop && <ConfirmDialog title={`Excluir ${drop.name}?`} confirm="Excluir ponto" tone="danger" busy={busy} onClose={() => setDrop(null)}
        onConfirm={() => void run(async () => { await rpc('access_point_delete', { p_tenant: t.tenant.id, p_id: drop.id }); await load(); setDrop(null); })}><p className="text-sm">O cadastro deste ponto sai da lista. Nenhum equipamento é acionado.</p></ConfirmDialog>}
      {edit && (
        <Modal title={edit.id ? 'Editar ponto de acesso' : 'Cadastrar ponto de acesso'} onClose={() => setEdit(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => {
            await rpc('access_point_save', { p_tenant: t.tenant.id, p_id: edit.id || null, p_name: edit.name, p_kind: edit.kind, p_location: edit.location || null });
            setEdit(null); await load(); }, 'Ponto de acesso salvo.'); }}>
            <Field label="Nome"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} minLength={2} maxLength={60} required placeholder="Ex.: Portão social" /></Field>
            <Field label="Tipo"><Select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>{Object.entries(AP_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Local (opcional)"><Input value={edit.location || ''} onChange={(e) => setEdit({ ...edit, location: e.target.value })} maxLength={80} /></Field>
            <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Salvar</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

/** Configuração do módulo (síndico com 'settings'): validade dos convites, entradas, documento e avisos. */
export function ConciergeSettingsCard() {
  const t = useTenant();
  const [cfg, setCfg] = useState<any | null>(null);
  const { busy, run } = useAction();
  useEffect(() => { rpc('concierge_settings_get', { p_tenant: t.tenant.id }).then(setCfg).catch(() => setCfg(null)); }, [t.tenant.id]);
  if (!t.hasModule('visitors') || !cfg) return null;
  const n = (k: string, min: number, max: number) => (e: React.ChangeEvent<HTMLInputElement>) => setCfg({ ...cfg, [k]: Math.min(max, Math.max(min, Number(e.target.value) || min)) });
  const b = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setCfg({ ...cfg, [k]: e.target.checked });
  return (
    <Card className="space-y-3">
      <p className="font-semibold">Visitantes e convites</p>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { setCfg(await rpc('concierge_settings_save', { p_tenant: t.tenant.id, p_cfg: cfg })); }, 'Configuração salva.'); }}>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Validade padrão (horas)"><Input type="number" min={1} max={720} value={cfg.pass_default_hours} onChange={n('pass_default_hours', 1, 720)} /></Field>
          <Field label="Validade máxima (dias)"><Input type="number" min={1} max={30} value={cfg.pass_max_days} onChange={n('pass_max_days', 1, 30)} /></Field>
          <Field label="Entradas por convite (máx.)"><Input type="number" min={1} max={20} value={cfg.pass_max_uses} onChange={n('pass_max_uses', 1, 20)} /></Field>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Permanência máxima (horas)" hint="Acima disso a visita aparece como excedida na Central."><Input type="number" min={1} max={72} value={cfg.max_stay_hours ?? 12} onChange={n('max_stay_hours', 1, 72)} /></Field>
          <Field label="Guardar dados de visitantes (dias)" hint="Depois disso nomes e placas são anonimizados (LGPD). Bloqueios ficam."><Input type="number" min={30} max={1825} value={cfg.retention_days ?? 365} onChange={n('retention_days', 30, 1825)} /></Field>
        </div>
        {([['residents_can_invite', 'Moradores podem criar convites'], ['require_document', 'Exigir os 4 últimos dígitos do documento'],
          ['notify_resident_on_arrival', 'Avisar o morador quando a visita entrar']] as const).map(([k, l]) => (
          <label key={k} className="flex items-center gap-2 text-sm min-h-11"><input type="checkbox" checked={!!cfg[k]} onChange={b(k)} /> {l}</label>
        ))}
        <Button type="submit" loading={busy}>Salvar</Button>
      </form>
    </Card>
  );
}
