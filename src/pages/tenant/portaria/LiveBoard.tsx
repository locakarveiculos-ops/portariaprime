import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Car, Clock, Home, LogOut, Search, ShieldAlert, UserCheck, Users, Wifi, WifiOff } from 'lucide-react';
import { rpc } from '../../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../../lib/tenant';
import { navigate } from '../../../lib/router';
import { dateTime } from '../../../lib/format';
import { Alert, Badge, Button, Card, Empty, Field, Modal, Spinner, inputCls, useAction } from '../../../components/ui';
import { CHANNEL, KIND } from './ConciergeParts';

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
export function LiveBoard() {
  const t = useTenant();
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [okAt, setOkAt] = useState<number | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [tick, setTick] = useState(Date.now());
  const [endShift, setEndShift] = useState(false);
  const [brief, setBrief] = useState<string | null>(null);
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

  return (
    <section aria-label="Portaria agora" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="flex items-center gap-2 text-muted" role="status" aria-live="polite">
          {!online ? <><WifiOff className="w-4 h-4 text-danger" aria-hidden /> Sem conexão: os dados abaixo podem estar desatualizados.</>
            : stale ? <><WifiOff className="w-4 h-4 text-warning" aria-hidden /> Atualização atrasada ({okAt ? since(new Date(okAt).toISOString(), tick) : '—'}).</>
            : <><Wifi className="w-4 h-4 text-success" aria-hidden /> Atualizado {okAt ? `há ${Math.round((tick - okAt) / 1000)} s` : 'agora'}.</>}
        </p>
        <Button variant="ghost" onClick={() => void load()}>Atualizar</Button>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      <QuickSearch onUnit={setBrief} onOut={(id) => act(() => rpc('visitor_check_out', { p_tenant: t.tenant.id, p_visit: id }), 'Saída registrada.')} />
      {!live ? (!error && <Spinner />) : (
        <>
          {live.handover && (
            <Card className="space-y-2 border-warning">
              <p className="font-semibold flex items-center gap-2"><AlertTriangle className="w-5 h-5 text-warning" aria-hidden />
                Passagem de plantão de {live.handover.closed_by_name || 'porteiro'} · {dateTime(live.handover.closed_at, t.tenant.timezone)}</p>
              {live.handover.note ? <p className="text-sm whitespace-pre-wrap">{live.handover.note}</p> : <p className="text-sm text-muted">Sem nota de passagem.</p>}
              {live.handover.summary && <p className="text-xs text-muted">Na saída: {live.handover.summary.inside} visitante(s) dentro, {live.handover.summary.parcels_waiting} encomenda(s) aguardando, {live.handover.summary.open_incidents} ocorrência(s) aberta(s).</p>}
              <Button loading={busy} onClick={() => void act(() => rpc('concierge_shift_ack', { p_tenant: t.tenant.id, p_shift: live.handover!.id }), 'Passagem recebida.')}>
                <UserCheck className="w-4 h-4" aria-hidden /> Li a passagem</Button>
            </Card>
          )}
          <Card className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm flex items-center gap-2"><Clock className="w-4 h-4" aria-hidden />
              {live.shift ? <>Turno de <strong>{live.shift.mine ? 'você' : live.shift.opened_by_name || 'outro porteiro'}</strong> desde {dateTime(live.shift.opened_at, t.tenant.timezone)}</>
                : 'Nenhum turno aberto.'}</p>
            {live.shift?.mine ? <Button variant="secondary" onClick={() => setEndShift(true)}>Encerrar turno</Button>
              : <Button variant="secondary" loading={busy} onClick={takeShift}>Assumir turno</Button>}
          </Card>
          <div className="grid gap-3 lg:grid-cols-2">
            {live.inside && (
              <Card className="space-y-2">
                <p className="font-semibold flex items-center gap-2"><Users className="w-5 h-5" aria-hidden /> No condomínio agora ({live.inside.length})</p>
                {live.inside.length === 0 ? <Empty title="Ninguém registrado dentro." /> : (
                  <ul className="divide-y divide-line text-sm">{live.inside.map((v) => (
                    <li key={v.id} className="py-2 flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{v.visitor_name} {v.overstay && <Badge tone="danger">Passou de {live.max_stay_hours} h</Badge>}</p>
                        <p className="text-xs text-muted">{v.unit} · {KIND[v.kind] || v.kind}{v.company ? ` · ${v.company}` : ''}{v.vehicle_plate ? ` · ${v.vehicle_plate}` : ''} · há {since(v.checked_in_at, tick)}
                          {v.by ? ` · por ${v.by}` : ''}{v.channel ? ` · ${CHANNEL[v.channel] || v.channel}` : ''}</p>
                      </div>
                      <Button variant="secondary" loading={busy} aria-label={`Registrar saída de ${v.visitor_name}`}
                        onClick={() => void act(() => rpc('visitor_check_out', { p_tenant: t.tenant.id, p_visit: v.id }), 'Saída registrada.')}><LogOut className="w-4 h-4" aria-hidden /> Saída</Button>
                    </li>))}</ul>)}
              </Card>
            )}
            {live.expected && (
              <Card className="space-y-2">
                <p className="font-semibold flex items-center gap-2"><Home className="w-5 h-5" aria-hidden /> Esperados nas próximas 12 h ({live.expected.length})</p>
                {live.expected.length === 0 ? <Empty title="Nenhum convite válido." /> : (
                  <ul className="divide-y divide-line text-sm">{live.expected.map((p) => (
                    <li key={p.id} className="py-2">
                      <p className="font-medium">{p.visitor_name} {!p.in_window && <Badge tone="warning">Fora do horário agora</Badge>}</p>
                      <p className="text-xs text-muted">{p.unit} · {KIND[p.kind] || p.kind}{p.window ? ` · ${p.window}` : ''}{p.vehicle_plate ? ` · ${p.vehicle_plate}` : ''} · até {dateTime(p.valid_until, t.tenant.timezone)} · {p.uses}/{p.max_uses} entrada(s)</p>
                    </li>))}</ul>)}
              </Card>
            )}
            {live.incidents && live.incidents.length > 0 && (
              <Card className="space-y-2">
                <p className="font-semibold flex items-center gap-2"><ShieldAlert className="w-5 h-5" aria-hidden /> Ocorrências abertas ({live.incidents.length})</p>
                <ul className="divide-y divide-line text-sm">{live.incidents.map((i) => (
                  <li key={i.id} className="py-2"><p className="font-medium">{i.title} <Badge tone={SEV[i.severity]}>{i.severity}</Badge></p>
                    <p className="text-xs text-muted">{i.category}{i.unit ? ` · ${i.unit}` : ''} · {dateTime(i.created_at, t.tenant.timezone)}</p></li>))}</ul>
                <Button variant="ghost" onClick={() => navigate(`/c/${t.tenant.slug}/visitantes?aba=ocorrencias`)}>Abrir ocorrências</Button>
              </Card>
            )}
          </div>
        </>
      )}
      {endShift && <EndShiftModal onClose={() => setEndShift(false)} onDone={() => { setEndShift(false); void load(); }} />}
      {brief && <UnitBriefModal unitId={brief} onClose={() => setBrief(null)} />}
    </section>
  );
}

/** Busca única: unidade, morador, visitante (cadastro e quem está dentro) e placa. "/" foca. */
function QuickSearch({ onUnit, onOut }: { onUnit: (id: string) => void; onOut: (visitId: string) => void }) {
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
      <label className="relative block">
        <span className="sr-only">Buscar unidade, morador, visitante ou placa</span>
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
        <input ref={ref} className={`${inputCls} pl-9`} placeholder="Buscar unidade, morador, visitante ou placa  ( / )" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} autoComplete="off" />
      </label>
      {busy && <Spinner />}
      {empty && <p className="text-sm text-muted">Nada encontrado.</p>}
      {res && !empty && (
        <div className="rounded-xl border border-line divide-y divide-line text-sm" aria-label="Resultados da busca">
          {res.units.map((u) => <button key={`u${u.id}`} type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2 min-h-11" onClick={() => onUnit(u.id)}>
            <Home className="inline w-4 h-4 mr-1" aria-hidden />{u.unit} <span className="text-muted">· unidade</span></button>)}
          {res.residents.map((r, i) => <button key={`r${i}`} type="button" className="w-full text-left px-3 py-2 hover:bg-surface-2 min-h-11" onClick={() => onUnit(r.unit_id)}>
            {r.name} <span className="text-muted">· morador · {r.unit}</span></button>)}
          {res.visitors.map((v) => <div key={`v${v.id}`} className="px-3 py-2 flex items-center gap-2 min-h-11">
            <span className="flex-1">{v.name} {v.blocked && <Badge tone="danger">Bloqueado</Badge>} {v.inside_visit_id && <Badge tone="success">Dentro</Badge>}
              <span className="text-muted"> · {KIND[v.kind] || v.kind}{v.company ? ` · ${v.company}` : ''}</span></span>
            {v.inside_visit_id && <Button variant="secondary" onClick={() => onOut(v.inside_visit_id!)}>Saída</Button>}</div>)}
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
        <Button type="submit" loading={busy} className="w-full">Encerrar turno</Button>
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
        <div className="space-y-3 text-sm">
          {!b.active && <Alert tone="warning">Unidade inativa.</Alert>}
          <div><p className="font-semibold">Moradores</p>{b.residents.length ? <p>{b.residents.join(', ')}</p> : <p className="text-muted">Nenhum morador ativo.</p>}</div>
          {!!b.notes?.length && <div><p className="font-semibold">Recados</p><ul className="list-disc pl-5">{b.notes.map((n) => <li key={n.id}>{n.title}{n.description ? ` — ${n.description}` : ''}</li>)}</ul></div>}
          {b.passes && <div><p className="font-semibold">Convites válidos</p>{b.passes.length ? <ul className="list-disc pl-5">{b.passes.map((p) => <li key={p.id}>{p.visitor_name} · {KIND[p.kind] || p.kind}{p.window ? ` · ${p.window}` : ''}{p.vehicle_plate ? ` · ${p.vehicle_plate}` : ''}</li>)}</ul> : <p className="text-muted">Nenhum.</p>}</div>}
          {b.inside && b.inside.length > 0 && <div><p className="font-semibold">Dentro agora</p><p>{b.inside.map((v) => v.visitor_name).join(', ')}</p></div>}
          {b.vehicles && <div><p className="font-semibold">Veículos</p>{b.vehicles.length ? <p>{b.vehicles.map((v) => [v.plate, v.model, v.color].filter(Boolean).join(' ')).join(' · ')}</p> : <p className="text-muted">Nenhum cadastrado.</p>}</div>}
          <p>{b.parcels_waiting} encomenda(s) aguardando retirada.</p>
          {t.hasModule('visitors') && <Button className="w-full" onClick={() => navigate(`/c/${t.tenant.slug}/visitantes?entrada=${unitId}`)}>Registrar entrada nesta unidade</Button>}
        </div>
      )}
    </Modal>
  );
}
