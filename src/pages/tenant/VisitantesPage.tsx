import React, { useCallback, useEffect, useState } from 'react';
import { QrCode, UserPlus, X } from 'lucide-react';
import { rpc } from '../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { dateTime, unitName } from '../../lib/format';
import { onLink } from '../../lib/router';
import { loadUnits } from '../../lib/packages';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, useAction } from '../../components/ui';
import { PageTitle } from './atlantico/context';
import { Related } from '../../ops/Related';
import { QRCodeDisplay } from '../../components/VisualCodes';
import { normPlate } from './portaria/ConciergeParts';
import { type Pass, type Visit, VisitorDesk } from './portaria/VisitorDesk';

const KIND: Record<string, string> = { visita: 'Visita', prestador: 'Prestador de serviço', entrega: 'Entrega', outro: 'Outro' };
const STATUS: Record<string, [string, 'success' | 'neutral' | 'warning' | 'danger']> = {
  active: ['Válido', 'success'], used: ['Usado', 'neutral'], expired: ['Vencido', 'warning'], revoked: ['Cancelado', 'danger'],
};
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
type Data = { passes: Pass[]; visits: Visit[] };

/**
 * Visitantes: o morador convida (QR de uso único com validade) e a portaria registra a entrada por QR ou manualmente
 * (com quem autorizou). Registrar a entrada não abre portão. Unidades e moradores são os mesmos de Encomendas.
 */
export function VisitantesPage({ units }: { units?: { id: string; block: string | null; label: string }[] }) {
  const t = useTenant();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState(false);
  const [shown, setShown] = useState<{ qr: string; name: string; until: string; id?: string } | null>(null);
  const on = t.hasModule('visitors');
  const load = useCallback(async () => { if (!on) return; await rpc<Data>('visitor_list', { p_tenant: t.tenant.id })
    .then((r) => { setData(r); setError(null); }).catch((e) => setError(e.message)); }, [t.tenant.id, on]);
  useEffect(() => { void load(); }, [load]);
  useRefreshWhileVisible(load, 30000);
  if (!on) return <Alert tone="warning">O módulo Visitantes não está contratado neste condomínio. Fale com a administração do Portaria Prime.</Alert>;
  return (
    <>
      {t.isStaff ? <VisitorDesk data={data} error={error} load={load} onInvite={() => setInvite(true)} /> : <MyVisits data={data} error={error} load={load} onInvite={() => setInvite(true)} />}
      {invite && <InviteModal units={units} onClose={() => setInvite(false)} onCreated={(r) => { setInvite(false); setShown(r); void load(); }} />}
      {shown && (
        <Modal title="Convite criado" onClose={() => setShown(null)}>
          <div className="space-y-3 text-center">
            <p className="text-sm">Envie este QR para <strong>{shown.name}</strong>. Vale uma vez, até {dateTime(shown.until, t.tenant.timezone)}.</p>
            <div className="inline-block rounded-2xl bg-white p-3"><QRCodeDisplay value={shown.qr} size={220} /></div>
            <p className="text-xs text-muted">Por segurança, o QR só aparece agora. Se perder, cancele e crie outro convite.</p>
            {t.hasModule('arrival_guide') && <a className="block underline font-semibold min-h-11 content-center" href={`/c/${t.tenant.slug}/areas?a=guia-chegada&convite=${shown.id || ''}`} onClick={onLink}>Enviar também o guia de chegada</a>}
            {'share' in navigator && <Button variant="secondary" onClick={() => navigator.share({ text: `Convite de acesso ao ${t.branding?.display_name || t.tenant.name}: ${shown.qr}` }).catch(() => {})}><QrCode className="w-4 h-4" aria-hidden /> Compartilhar código</Button>}
          </div>
        </Modal>
      )}
    </>
  );
}

/** Aplicativo do morador: convites e visitas da própria unidade. */
function MyVisits({ data, error, load, onInvite }: { data: Data | null; error: string | null; load: () => Promise<unknown>; onInvite: () => void }) {
  const t = useTenant();
  const { run } = useAction();
  const revoke = (p: Pass) => { if (confirm(`Cancelar o convite de ${p.visitor_name}?`)) void run(async () => { await rpc('visitor_pass_revoke', { p_tenant: t.tenant.id, p_pass: p.id }); await load(); }, 'Convite cancelado.'); };
  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><PageTitle>Visitantes</PageTitle>
          <p className="text-sm text-muted">Convide visitas e prestadores. Cada convite tem um QR de uso único com validade.</p></div>
        <div className="flex flex-wrap gap-2" data-tour="visitantes-acoes"><Button onClick={onInvite}><UserPlus className="w-4 h-4" aria-hidden /> Novo convite</Button></div>
      </div>
      <Related keys={['entradas', 'autorizar-visitas', 'guia-chegada', 'reunioes']} />
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      {!data && !error ? <Spinner /> : data && (
        <>
          <Card className="space-y-2" data-tour="visitantes-convites">
            <h2 className="font-semibold">Convites</h2>
            {data.passes.length === 0 ? <Empty title="Nenhum convite">Toque em “Novo convite” para gerar o QR da visita.</Empty> : (
              <ul className="divide-y divide-line">{data.passes.map((p) => (
                <li key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="min-w-0"><p className="font-medium">{p.visitor_name} <span className="text-muted font-normal">· {p.unit}</span></p>
                    <p className="text-xs text-muted">{KIND[p.kind]} · {dateTime(p.valid_from, t.tenant.timezone)} até {dateTime(p.valid_until, t.tenant.timezone)} · {p.uses}/{p.max_uses} uso(s)
                      {p.window ? ` · ${p.window}` : ''}{p.vehicle_plate ? ` · placa ${p.vehicle_plate}` : ''}{p.notes ? ` · ${p.notes}` : ''}</p></div>
                  <div className="flex items-center gap-2"><Badge tone={STATUS[p.status]?.[1]}>{STATUS[p.status]?.[0] || p.status}</Badge>
                    {p.status === 'active' && <Button variant="ghost" onClick={() => revoke(p)} aria-label={`Cancelar convite de ${p.visitor_name}`}><X className="w-4 h-4" /></Button>}</div>
                </li>))}</ul>
            )}
          </Card>
          {data.visits.length > 0 && (
            <Card className="space-y-2"><h2 className="font-semibold">Visitas recentes</h2>
              <ul className="divide-y divide-line text-sm">{data.visits.map((v) => (
                <li key={v.id} className="py-2"><p className="font-medium">{v.visitor_name}</p>
                  <p className="text-xs text-muted">Entrou {dateTime(v.checked_in_at, t.tenant.timezone)}{v.checked_out_at ? ` · saiu ${dateTime(v.checked_out_at, t.tenant.timezone)}` : ''}</p></li>))}</ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function useUnits(given?: { id: string; block: string | null; label: string }[]) {
  const t = useTenant();
  const [units, setUnits] = useState(given || null);
  useEffect(() => {
    if (given) return;
    // Equipe lê as unidades ativas (mesma consulta da portaria); morador usa as próprias (perfil do app).
    (t.isStaff ? loadUnits(t.tenant.id).then((u) => u.filter((x) => x.active)) : rpc<any>('resident_profile', { p_tenant: t.tenant.id }).then((p) => p.units))
      .then((u) => setUnits(Array.isArray(u) ? u : [])).catch(() => setUnits([]));
  }, [given, t.isStaff, t.tenant.id]);
  return units;
}

function InviteModal({ units: given, onClose, onCreated }: { units?: any[]; onClose: () => void; onCreated: (r: { qr: string; name: string; until: string; id?: string }) => void }) {
  const t = useTenant();
  const units = useUnits(given);
  const now = new Date();
  const [f, setF] = useState({ unit: '', name: '', kind: 'visita', from: local(now), until: local(new Date(now.getTime() + 24 * 3600_000)), uses: 1, doc: '', notes: '',
    days: [] as number[], tFrom: '', tUntil: '', plate: '' });
  const { busy, run } = useAction();
  useEffect(() => { if (units?.length === 1 && !f.unit) setF((x) => ({ ...x, unit: units[0].id })); }, [units, f.unit]);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await rpc<any>('visitor_pass_create', { p_tenant: t.tenant.id, p_unit: f.unit, p_name: f.name, p_kind: f.kind,
        p_valid_from: new Date(f.from).toISOString(), p_valid_until: new Date(f.until).toISOString(), p_max_uses: f.uses,
        p_document_last4: f.doc || null, p_notes: f.notes || null, p_weekdays: f.days.length ? f.days : null,
        p_time_from: f.tFrom || null, p_time_until: f.tUntil || null, p_vehicle_plate: f.plate || null });
      onCreated({ qr: r.qr, name: f.name, until: r.valid_until, id: r.id });
    });
  };
  return (
    <Modal title="Novo convite" onClose={onClose}>
      {!units ? <Spinner /> : (
        <form className="space-y-3" onSubmit={save}>
          {units.length !== 1 && <Field label="Unidade"><Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} required>
            <option value="">Selecione</option>{units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}</Select></Field>}
          <Field label="Nome do visitante"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} minLength={2} maxLength={120} required autoComplete="off" /></Field>
          <Field label="Tipo"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Vale a partir de"><Input type="datetime-local" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required /></Field>
            <Field label="Vale até" hint="Máximo de 30 dias."><Input type="datetime-local" value={f.until} min={f.from} onChange={(e) => setF({ ...f, until: e.target.value })} required /></Field>
          </div>
          <Field label="Quantas entradas" hint="1 = uso único."><Input type="number" min={1} max={20} value={f.uses} onChange={(e) => setF({ ...f, uses: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })} /></Field>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Dias permitidos (opcional)</legend>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Dias da semana">
              {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => (
                <button key={d} type="button" aria-pressed={f.days.includes(i)} onClick={() => setF({ ...f, days: f.days.includes(i) ? f.days.filter((x) => x !== i) : [...f.days, i].sort() })}
                  className={`min-h-11 min-w-11 px-2 rounded-lg border text-sm ${f.days.includes(i) ? 'border-primary bg-primary text-primary-fg' : 'border-line bg-surface'}`}>{d}</button>))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Das (opcional)"><Input type="time" value={f.tFrom} onChange={(e) => setF({ ...f, tFrom: e.target.value })} /></Field>
              <Field label="Até"><Input type="time" value={f.tUntil} onChange={(e) => setF({ ...f, tUntil: e.target.value })} required={!!f.tFrom} /></Field>
            </div>
            <p className="text-xs text-muted">Para diarista ou prestador recorrente: o convite só vale nesses dias e horários (horário do condomínio).</p>
          </fieldset>
          <Field label="Placa do veículo (opcional)" hint="AAA1A23 ou AAA1234"><Input value={f.plate} onChange={(e) => setF({ ...f, plate: normPlate(e.target.value) })} maxLength={8} autoComplete="off" /></Field>
          <Field label="Documento (só os 4 últimos dígitos, opcional)" hint="Guardamos o mínimo necessário."><Input value={f.doc} onChange={(e) => setF({ ...f, doc: e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(-4) })} inputMode="numeric" maxLength={4} /></Field>
          <Field label="Observação (opcional)"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={300} placeholder="Ex.: técnico da internet" /></Field>
          <div className={t.isStaff ? 'dk-form-foot' : undefined}><Button type="submit" loading={busy} className="w-full">Gerar convite</Button></div>
        </form>
      )}
    </Modal>
  );
}
