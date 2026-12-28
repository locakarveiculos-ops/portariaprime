import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Car, Clock, Home, LogOut, RefreshCw, Ticket, UserCheck, UsersRound, Wifi, WifiOff } from 'lucide-react';
import { rpc } from '../../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../../lib/tenant';
import { navigate } from '../../../lib/router';
import { dateTime } from '../../../lib/format';
import { Alert, Badge, Button, Field, Modal, Spinner, inputCls, useAction } from '../../../components/ui';
import { EmptyState, Facts, Panel, Person, SearchBox } from '../../../components/desk';
import { CATEGORY, CHANNEL, KIND } from './ConciergeParts';
import { ExitDialog, type Leaving } from './ExitDialog';
import { stay, visitKind } from './visit';

interface Live {
  now: string; max_stay_hours: number;
  shift: { id: string; opened_at: string; mine: boolean; opened_by_name: string | null } | null;
  handover: { id: string; closed_at: string; note: string | null; closed_by_name: string | null; summary: { inside: number; parcels_waiting: number; open_incidents: number } | null } | null;
  parcels: { waiting: number; refused: number };
  inside: { id: string; visitor_name: string; kind: string; company: string | null; unit: string; unit_id: string; vehicle_plate: string | null;
    checked_in_at: string; method: string; channel: string | null; by: string | null; overstay: boolean }[] | null;
  expected: { id: string; visitor_name: string; kind: string; unit: string; unit_id: string; valid_from: string; valid_until: string; uses: number;
    max_uses: number; vehicle_plate: string | null; window: string | null; in_window: boolean }[] | null;
  incidents: { id: string; title: string; category: string; severity: string; created_at: string; unit: string | null }[] | null;
  modules: { visitors: boolean; incident: boolean; garage: boolean };
}
interface Found {
  units: { id: string; unit: string }[]; residents: { name: string; unit_id: string; unit: string }[];
  visitors: { id: string; name: string; kind: string; company: string | null; blocked: boolean; inside_visit_id: string | null }[];
  vehicles: { plate: string; unit: string | null; unit_id: string | null; model?: string | null; color?: string | null; visitor_name?: string; source: string }[];
}

const SEV: Record<string, 'danger' | 'warning' | 'neutral'> = { alta: 'danger', media: 'warning', baixa: 'neutral' };
const since = (iso: string, now: number) => { const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/**
 * Painel ao vivo da portaria (módulo Portaria): turno e passagem de plantão, quem está dentro (permanência excedida),
 * quem é esperado, ocorrências abertas e busca única (unidade, morador, visitante, placa). Atualiza a cada 15 s
 * com a tela aberta e mostra quando foi a última atualização e se está sem conexão — nunca finge estar ao vivo.
 * Atalho: "/" foca a busca.
 */
export function LiveBoard({ actions }: { actions?: React.ReactNode }) {
  const t = useTenant();
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [okAt, setOkAt] = useState<number | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [tick, setTick] = useState(Date.now());
  const [endShift, setEndShift] = useState(false);
  const [brief, setBrief] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const { busy, run } = useAction();
  const load = useCallback(() => rpc<Live>('concierge_live', { p_tenant: t.tenant.id })
    .then((r) => { setLive(r); setError(null); setOkAt(Date.now()); }).catch((e) => setError(e.message)), [t.tenant.id]);
  useEffect(() => { void load(); }, [load]);
  useRefreshWhileVisible(load, 15000);
  useEffect(() => {
    const on = () => { setOnline(true); void load(); }, off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    const id = setInterval(() => setTick(Date.now()), 5000);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); clearInterval(id); };
  }, [load]);

  const stale = okAt !== null && tick - okAt > 45000;
  const act = (fn: () => Promise<unknown>, ok?: string) => run(async () => { await fn(); await load(); }, ok);
  const takeShift = () => {
    if (live?.shift && !live.shift.mine && !confirm(`O turno de ${live.shift.opened_by_name || 'outro porteiro'} será encerrado sem passagem formal. Assumir mesmo assim?`)) return;
    void act(() => rpc('concierge_shift_start', { p_tenant: t.tenant.id }), 'Turno assumido.');
  };

  const slug = t.tenant.slug, now = Math.max(tick, okAt || 0);
  return (
    <section aria-label="Portaria agora" className="dk-page">
      {live?.handover && (
        <Panel className="dk-alert" title={<><AlertTriangle className="w-5 h-5" aria-hidden /> Passagem de plantão de {live.handover.closed_by_name || 'porteiro'}</>}
          tools={<Button loading={busy} onClick={() => void act(() => rpc('concierge_shift_ack', { p_tenant: t.tenant.id, p_shift: live.handover!.id }), 'Passagem recebida.')}><UserCheck className="w-4 h-4" aria-hidden /> Li a passagem</Button>}>
          <div className="dk-pad space-y-1">
            <p className="text-sm text-muted">Encerrado em {dateTime(live.handover.closed_at, t.tenant.timezone)}</p>
            {live.handover.note ? <p className="whitespace-pre-wrap">{live.handover.note}</p> : <p className="text-sm text-muted">Sem nota de passagem.</p>}
            {live.handover.summary && <p className="text-sm text-muted">Na saída: {live.handover.summary.inside} visitante(s) dentro, {live.handover.summary.parcels_waiting} encomenda(s) aguardando, {live.handover.summary.open_incidents} ocorrência(s) aberta(s).</p>}
          </div>
        </Panel>
      )}
      {actions}
      <QuickSearch onUnit={setBrief} onOut={(v) => setLeaving(live?.inside?.find((x) => x.id === v.id) || v)} />
      <div className="dk-strip">
        {live && <p className="flex items-center gap-2"><Clock className="w-4 h-4 shrink-0" aria-hidden />
          {live.shift ? <span>Turno de <strong>{live.shift.mine ? 'você' : live.shift.opened_by_name || 'outro porteiro'}</strong> desde {dateTime(live.shift.opened_at, t.tenant.timezone)}</span> : 'Nenhum turno aberto.'}</p>}
        <p className="flex items-center gap-2 text-muted" role="status" aria-live="polite">
          {!online ? <><WifiOff className="w-4 h-4 text-danger" aria-hidden /> Sem conexão: os dados abaixo podem estar desatualizados.</>
            : stale ? <><WifiOff className="w-4 h-4 text-warning" aria-hidden /> Atualização atrasada ({okAt ? since(new Date(okAt).toISOString(), tick) : '—'}).</>
            : <><Wifi className="w-4 h-4 text-success" aria-hidden /> Atualizado {okAt ? `há ${Math.max(0, Math.round((tick - okAt) / 1000))} s` : 'agora'}.</>}
        </p>
        <span className="dk-end">
          <Button variant="ghost" className="px-3" onClick={() => void load()}><RefreshCw className="w-4 h-4" aria-hidden /> Atualizar</Button>
          {live && (live.shift?.mine ? <Button variant="secondary" onClick={() => setEndShift(true)}>Encerrar turno</Button> : <Button variant="secondary" loading={busy} onClick={takeShift}>Assumir turno</Button>)}
        </span>
      </div>
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      {!live ? (!error && <Spinner />) : (live.inside || live.expected || !!live.incidents?.length) && (
        <div className="dk-split">
          <div>
            {live.inside && (
              <Panel title="No condomínio agora" count={live.inside.length} link={{ href: `/c/${slug}/visitantes`, label: 'Ver todos' }}>
                {live.inside.length === 0 ? <EmptyState icon={UsersRound} title="Ninguém registrado dentro." /> : (
                  <ul className="dk-rows">{live.inside.map((v) => (
                    <li key={v.id} className="dk-line">
                      <Person name={v.visitor_name} tone={visitKind(v.kind)[1]} extra={v.overstay && <Badge tone="danger">Passou de {live.max_stay_hours} h</Badge>}
                        sub={[v.unit, visitKind(v.kind)[0], v.company, v.vehicle_plate, stay(v.checked_in_at, now), v.by && `por ${v.by}`, v.channel && (CHANNEL[v.channel] || v.channel)].filter(Boolean).join(' · ')} />
                      <Button variant="secondary" aria-label={`Registrar saída de ${v.visitor_name}, ${v.unit}`} onClick={() => setLeaving(v)}><LogOut className="w-4 h-4" aria-hidden /> Registrar saída</Button>
                    </li>))}</ul>)}
              </Panel>
            )}
          </div>
          <div>
            {live.incidents && live.incidents.length > 0 && (
              <Panel title="Ocorrências abertas" count={live.incidents.length} link={{ href: `/c/${slug}/visitantes?aba=ocorrencias`, label: 'Abrir ocorrências' }}>
                <ul className="dk-rows">{live.incidents.map((i) => (
                  <li key={i.id} className="dk-line"><div><p className="font-semibold">{i.title}</p>
                    <p className="text-sm text-muted">{CATEGORY[i.category] || i.category}{i.unit ? ` · ${i.unit}` : ''} · {dateTime(i.created_at, t.tenant.timezone)}</p></div><Badge tone={SEV[i.severity]}>Gravidade {i.severity === 'media' ? 'média' : i.severity}</Badge></li>))}</ul>
              </Panel>
            )}
            {live.expected && (
              <Panel title="Esperados nas próximas 12 h" count={live.expected.length} link={{ href: `/c/${slug}/visitantes?aba=convites`, label: 'Ver convites' }}>
                {live.expected.length === 0 ? <EmptyState icon={Ticket} title="Nenhum convite válido." /> : (
                  <ul className="dk-rows">{live.expected.map((p) => (
                    <li key={p.id} className="dk-line"><Person name={p.visitor_name} tone={visitKind(p.kind)[1]} extra={!p.in_window && <Badge tone="warning">Fora do horário agora</Badge>}
                      sub={[p.unit, visitKind(p.kind)[0], p.window, p.vehicle_plate, `até ${dateTime(p.valid_until, t.tenant.timezone)}`, `${p.uses}/${p.max_uses} entrada(s)`].filter(Boolean).join(' · ')} /></li>))}</ul>)}
              </Panel>
            )}
          </div>
        </div>
      )}
      {endShift && <EndShiftModal onClose={() => setEndShift(false)} onDone={() => { setEndShift(false); void load(); }} />}
      {brief && <UnitBriefModal unitId={brief} onClose={() => setBrief(null)} />}
      {leaving && <ExitDialog visit={leaving} gone={!!live?.inside && !live.inside.some((v) => v.id === leaving.id)} onClose={() => setLeaving(null)} onDone={load} />}
    </section>
  );
}

/** Busca única: unidade, morador, visitante (cadastro e quem está dentro) e placa. "/" foca. */
function QuickSearch({ onUnit, onOut }: { onUnit: (id: string) => void; onOut: (v: Leaving) => void }) {
  const t = useTenant();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (e.key === '/' && !(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable))) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setRes(null); return; }
    setBusy(true);
    const id = setTimeout(() => rpc<Found>('concierge_search', { p_tenant: t.tenant.id, p_query: q }).then(setRes).catch(() => setRes(null)).finally(() => setBusy(false)), 250);
    return () => clearTimeout(id);
  }, [q, t.tenant.id]);
  const empty = res && !res.units.length && !res.residents.length && !res.visitors.length && !res.vehicles.length;
  return (
    <div className="space-y-2">
      <SearchBox ref={ref} label="Buscar unidade, morador, visitante ou placa" placeholder="Buscar unidade, morador, visitante ou placa  ( / )" value={q} onChange={setQ} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
      {busy && <Spinner />}
      {empty && <p className="text-sm text-muted">Nada encontrado.</p>}
      {res && !empty && (
        <div className="dk-panel divide-y divide-line overflow-hidden" role="group" aria-label="Resultados da busca">
          {res.units.map((u) => <button key={`u${u.id}`} type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2 min-h-11" onClick={() => onUnit(u.id)}>
            <Home className="inline w-4 h-4 mr-1" aria-hidden />{u.unit} <span className="text-muted">· unidade</span></button>)}
          {res.residents.map((r, i) => <button key={`r${i}`} type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2 min-h-11" onClick={() => onUnit(r.unit_id)}>
            {r.name} <span className="text-muted">· morador · {r.unit}</span></button>)}
          {res.visitors.map((v) => <div key={`v${v.id}`} className="px-3 py-2 flex items-center gap-2 min-h-11">
            <span className="flex-1">{v.name} {v.blocked && <Badge tone="danger">Bloqueado</Badge>} {v.inside_visit_id && <Badge tone="success">Dentro</Badge>}
              <span className="text-muted"> · {KIND[v.kind] || v.kind}{v.company ? ` · ${v.company}` : ''}</span></span>
            {v.inside_visit_id && <Button variant="secondary" aria-label={`Registrar saída de ${v.name} (resultado da busca)`} onClick={() => onOut({ id: v.inside_visit_id!, visitor_name: v.name, unit: '', kind: v.kind, checked_in_at: '' })}><LogOut className="w-4 h-4" aria-hidden /> Registrar saída</Button>}</div>)}
          {res.vehicles.map((v, i) => <button key={`c${i}`} type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2 min-h-11" disabled={!v.unit_id} onClick={() => v.unit_id && onUnit(v.unit_id)}>
            <Car className="inline w-4 h-4 mr-1" aria-hidden /><strong>{v.plate}</strong> <span className="text-muted">· {v.source === 'visita' ? `visitante ${v.visitor_name || ''} (dentro)` : [v.model, v.color].filter(Boolean).join(' ') || 'veículo cadastrado'}{v.unit ? ` · ${v.unit}` : ''}</span></button>)}
        </div>
      )}
    </div>
  );
}

function EndShiftModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title="Encerrar turno" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { await rpc('concierge_shift_end', { p_tenant: t.tenant.id, p_note: note.trim() || null }); onDone(); }, 'Turno encerrado.'); }}>
        <Field label="Passagem para o próximo porteiro" hint="Pendências, recados, quem ainda está dentro, ocorrências em andamento.">
          <textarea className={`${inputCls} min-h-32`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
        <p className="text-xs text-muted">O resumo (visitantes dentro, encomendas aguardando e ocorrências abertas) é anexado automaticamente.</p>
        <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Encerrar turno</Button></div>
      </form>
    </Modal>
  );
}

interface Brief { unit: string; active: boolean; residents: string[]; parcels_waiting: number; notes: { id: string; title: string; description: string | null }[] | null;
  passes: { id: string; visitor_name: string; kind: string; window: string | null; vehicle_plate: string | null; valid_until: string }[] | null;
  inside: { id: string; visitor_name: string; checked_in_at: string }[] | null; vehicles: { plate: string; model: string | null; color: string | null }[] | null }

/** Resumo da unidade para conferir a autorização antes de liberar: moradores, recados, convites, quem está dentro e veículos. */
function UnitBriefModal({ unitId, onClose }: { unitId: string; onClose: () => void }) {
  const t = useTenant();
  const [b, setB] = useState<Brief | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { rpc<Brief>('unit_brief', { p_tenant: t.tenant.id, p_unit: unitId }).then(setB).catch((e) => setError(e.message)); }, [unitId, t.tenant.id]);
  return (
    <Modal title={b ? `Unidade ${b.unit}` : 'Unidade'} onClose={onClose}>
      {error ? <Alert tone="danger">{error}</Alert> : !b ? <Spinner /> : (
        <div className="space-y-3">
          {!b.active && <Alert tone="warning">Unidade inativa.</Alert>}
          <Facts rows={[['Moradores', b.residents.length ? b.residents.join(', ') : 'Nenhum morador ativo.'], ['Dentro agora', b.inside && b.inside.length > 0 && b.inside.map((v) => v.visitor_name).join(', ')],
            ['Convites válidos', b.passes && (b.passes.length ? b.passes.map((p) => <span key={p.id} className="block">{[p.visitor_name, KIND[p.kind] || p.kind, p.window, p.vehicle_plate].filter(Boolean).join(' · ')}</span>) : 'Nenhum.')],
            ['Veículos', b.vehicles && (b.vehicles.length ? b.vehicles.map((v) => [v.plate, v.model, v.color].filter(Boolean).join(' ')).join(' · ') : 'Nenhum cadastrado.')], ['Encomendas aguardando', String(b.parcels_waiting)]]} />
          {!!b.notes?.length && <div><p className="font-semibold">Recados</p><ul className="list-disc pl-5 text-sm">{b.notes.map((n) => <li key={n.id}>{n.title}{n.description ? `: ${n.description}` : ''}</li>)}</ul></div>}
          {t.hasModule('visitors') && <Button className="w-full" onClick={() => navigate(`/c/${t.tenant.slug}/visitantes?entrada=${unitId}`)}>Registrar entrada nesta unidade</Button>}
        </div>
      )}
    </Modal>
  );
}
