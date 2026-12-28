import { nowIso, store } from './store';
import { fail, myUnits, staff, tenant, unitText, WAITING, type Handler } from './rpc';
import { OPS_CATALOG, OPS_HANDLERS } from './rpc-ops';

/**
 * Módulos novos na /demonstracao (mesmos nomes de RPC das migrations 20261118000100/0200): Visitantes e Central
 * ligados para mostrar o fluxo; dados fictícios em memória. Gateway: um simulador "online" claramente marcado.
 */
const CATALOG = [
  ['parcels', 'Encomendas', 'P0', false, true], ['visitors', 'Visitantes', 'P0', false, true], ['concierge', 'Portaria', 'P0', false, true],
  ['incident', 'Ocorrências', 'P1', false, true], ['cctv', 'Câmeras', 'P1', true, true], ['access_control', 'Controle de acesso', 'P2', false, true],
  ['intercom', 'Interfonia', 'P2', false, true], ['garage', 'Garagem', 'P1', false, true], ['remote_operations', 'Central remota', 'P3', false, true],
  ['analytics_ai', 'Inteligência', 'P3', false, true], ...OPS_CATALOG,
] as const;
const ON = new Set(['parcels', 'visitors', 'concierge', 'incident', 'garage', 'access_control', 'cctv', 'intercom', 'analytics_ai', 'remote_operations', ...OPS_CATALOG.map((c) => c[0])]);
// V3: turnos, bloqueios e veículos fictícios em memória (mesmas RPCs da migration 20261217000100).
type Shift = { id: string; opened_by: string; opened_at: string; closed_at: string | null; closed_by_name: string | null; note: string | null; received_at: string | null; summary: any };
const shifts: Shift[] = [];
const blocked: { id: string; full_name: string; kind: string; company: string | null; document_last4: string | null; blocked_reason: string; blocked_at: string }[] = [];
const vehicles: { id: string; unit_id: string; plate: string; model: string | null; color: string | null; owner_kind: string }[] = [];
const normPlate = (v: unknown) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
type Incident = { id: string; category: string; severity: string; title: string; description: string | null; status: string; resolution: string | null; created_at: string; closed_at: string | null; unit_id: string | null; key: string };
const incidents: Incident[] = [];
const points: { id: string; name: string; kind: string; location: string | null }[] = [
  { id: 'ap-1', name: 'Portão social', kind: 'portao_pedestre', location: 'Entrada principal' }, { id: 'ap-2', name: 'Câmera da guarita', kind: 'camera', location: null }];
let cfg = { pass_default_hours: 24, pass_max_days: 30, pass_max_uses: 5, require_document: false, residents_can_invite: true, notify_resident_on_arrival: true };
type Pass = { id: string; unit_id: string; visitor_name: string; kind: string; notes: string | null; valid_from: string; valid_until: string; uses: number; max_uses: number; status: string; qr: string };
type Visit = { id: string; pass_id: string | null; unit_id: string; visitor_name: string; kind: string; method: string; authorized_by_name: string | null; checked_in_at: string; checked_out_at: string | null; key: string };
const passes: Pass[] = [];
const visits: Visit[] = [];
const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const status = (p: Pass) => (p.status === 'revoked' ? 'revoked' : Date.parse(p.valid_until) <= Date.now() ? 'expired' : p.uses >= p.max_uses ? 'used' : 'active');
const mine = (unit: string) => store.user.role !== 'morador' || myUnits().includes(unit);
const seed = () => {
  if (passes.length) return;
  const u = store.s.units[0]?.id, u2 = store.s.units[1]?.id;
  if (!u) return;
  passes.push({ id: crypto.randomUUID(), unit_id: u, visitor_name: 'Paula Fictícia', kind: 'visita', notes: null, valid_from: hours(-1), valid_until: hours(10), uses: 0, max_uses: 1, status: 'active', qr: `PV1.${'d'.repeat(64)}` });
  visits.push({ id: crypto.randomUUID(), pass_id: null, unit_id: u2 || u, visitor_name: 'Técnico da Internet (exemplo)', kind: 'prestador', method: 'manual', authorized_by_name: 'Morador pelo interfone', checked_in_at: hours(-0.5), checked_out_at: null, key: 'seed' });
};

// Somente /demonstracao. Nenhum ticket de vídeo, áudio ou comando de hardware.
const exampleTasks = new Map<string, any[]>();
const demoTeam = [{id:'op-demo',name:'Operador de exemplo',enabled:true}];
function exampleBoard(key: string) {
  const access=key==='access_control';
  if (!exampleTasks.has(key)) exampleTasks.set(key,[{id:crypto.randomUUID(),subject:access?'Hall social · convite 42':'Conferir interfone do bloco B',
    created_at:nowIso(),expires_at:access?new Date(Date.now()+900000).toISOString():null,priority:'normal',status:'pending',own:false}]);
  return exampleTasks.get(key)!;
}

export const MODULE_HANDLERS: Record<string, Handler> = {
  ...OPS_HANDLERS,
  prime_cameras: a => {tenant(a);staff();return [{id:'cam-hall',name:'Entrada social',vendor:'Exemplo',driver:'onvif',state:'online',homologation:'candidate',gateway:'Simulador',ready:false}]},
  prime_ringing: a => {tenant(a);return false},
  prime_call: a => {tenant(a);if(a.p_action!=='list')fail('Sem áudio na demonstração.');return []},
  prime_desks: () => {staff();return [{name:'Demonstração',slug:'demonstracao',waiting:exampleBoard('remote_operations').filter(r=>r.status==='pending').length}]},
  prime_operator_set: a => {tenant(a);if(store.user.role!=='admin')fail('Sem permissão.');demoTeam[0].enabled=!!a.p_enabled;return null},
  prime_board: a => {tenant(a);staff();return {manage:store.user.role==='admin',items:exampleBoard(a.p_module),team:demoTeam}},
  prime_task: a => {
    tenant(a);staff();const arr=exampleBoard(a.p_module);
    if(a.p_action==='create'){arr.unshift({id:a.p_id,subject:a.p_text,priority:a.p_urgent?'urgent':'normal',status:'pending',created_at:nowIso(),own:true});return a.p_id}
    const row=arr.find(x=>x.id===a.p_id);
    if(!row)fail('Solicitação ausente.');
    if(['approve','deny'].includes(a.p_action)&&(row.own||store.user.role!=='admin'))fail('A aprovação exige outro responsável.');
    row.status=({claim:'accepted',release:'pending',approve:'accepted',deny:'denied',revoke:'revoked',consume:'completed',close:'completed'} as Record<string,string>)[a.p_action];
    row.mine=true;row.note=a.p_text;return row.id
  },
  prime_analytics: a => {
    tenant(a);if(store.user.role!=='admin')fail('Sem permissão.');
    return {days:[22,29,23,26,30,24,28,41].map((received,i)=>({received,picked:received-3,day:new Date(Date.now()-(7-i)*86400000).toISOString().slice(0,10),exceptions:0})),
      baseline:26,active_days:7,alerts:{peak:true,exceptions:false,backlog:0}}
  },
  concierge_live: (a) => {
    tenant(a); staff(); seed();
    const open = shifts.find((x) => !x.closed_at), last = shifts.find((x) => x.closed_at && !x.received_at);
    return {
      now: nowIso(), max_stay_hours: 12,
      shift: open ? { id: open.id, opened_at: open.opened_at, mine: open.opened_by === store.user.id, opened_by_name: store.user.full_name } : null,
      handover: last ? { id: last.id, closed_at: last.closed_at, note: last.note, closed_by_name: last.closed_by_name, summary: last.summary } : null,
      parcels: { waiting: store.s.packages.filter((p) => WAITING.includes(p.status)).length, refused: 0 },
      inside: visits.filter((v) => !v.checked_out_at).map((v) => ({ id: v.id, visitor_name: v.visitor_name, kind: v.kind, company: null, unit: unitText(v.unit_id), unit_id: v.unit_id,
        vehicle_plate: null, checked_in_at: v.checked_in_at, method: v.method, channel: v.method === 'qr' ? 'qr' : 'interfone', by: store.user.full_name,
        overstay: Date.now() - Date.parse(v.checked_in_at) > 12 * 3600_000 })),
      expected: passes.filter((p) => status(p) === 'active').map((p) => ({ id: p.id, visitor_name: p.visitor_name, kind: p.kind, unit: unitText(p.unit_id), unit_id: p.unit_id,
        valid_from: p.valid_from, valid_until: p.valid_until, uses: p.uses, max_uses: p.max_uses, vehicle_plate: null, window: null, in_window: true })),
      incidents: incidents.filter((i) => i.status === 'aberta').map((i) => ({ id: i.id, title: i.title, category: i.category, severity: i.severity, created_at: i.created_at, unit: unitText(i.unit_id) })),
      modules: { visitors: true, incident: true, garage: true, cctv: false, access_control: false },
    };
  },
  concierge_shift_start: (a) => {
    tenant(a); staff();
    const open = shifts.find((x) => !x.closed_at);
    if (open && open.opened_by === store.user.id) return { id: open.id, opened_at: open.opened_at, replayed: true };
    if (open) Object.assign(open, { closed_at: nowIso(), closed_by_name: store.user.full_name, note: 'Turno encerrado automaticamente: assumido sem passagem formal.' });
    const sh: Shift = { id: crypto.randomUUID(), opened_by: store.user.id, opened_at: nowIso(), closed_at: null, closed_by_name: null, note: null, received_at: null, summary: null };
    shifts.unshift(sh); return { id: sh.id, opened_at: sh.opened_at, replayed: false };
  },
  concierge_shift_end: (a) => {
    tenant(a); staff();
    const open = shifts.find((x) => !x.closed_at) || fail('Nenhum turno aberto.');
    Object.assign(open!, { closed_at: nowIso(), closed_by_name: store.user.full_name, note: a.p_note || null,
      summary: { inside: visits.filter((v) => !v.checked_out_at).length, parcels_waiting: store.s.packages.filter((p) => WAITING.includes(p.status)).length,
        open_incidents: incidents.filter((i) => i.status === 'aberta').length } });
    return { id: open!.id, closed_at: open!.closed_at, summary: open!.summary };
  },
  concierge_shift_ack: (a) => { tenant(a); staff(); const sh = shifts.find((x) => x.id === a.p_shift) || fail('Turno não encontrado.'); sh!.received_at ||= nowIso(); return { id: sh!.id, received_at: sh!.received_at }; },
  concierge_shift_history: (a) => { tenant(a); staff(); return shifts.map((x) => ({ ...x, opened_by_name: store.user.full_name, handover_note: x.note })); },
  concierge_search: (a) => {
    tenant(a); staff(); seed();
    const q = String(a.p_query || '').toLowerCase(), plate = normPlate(a.p_query);
    if (q.length < 2) return { units: [], residents: [], visitors: [], vehicles: [] };
    return {
      units: store.s.units.filter((u) => unitText(u.id).toLowerCase().includes(q)).slice(0, 10).map((u) => ({ id: u.id, unit: unitText(u.id) })),
      residents: [],
      visitors: visits.filter((v) => v.visitor_name.toLowerCase().includes(q)).slice(0, 10).map((v) => ({ id: `prof-${v.id}`, name: v.visitor_name, kind: v.kind, company: null,
        blocked: false, inside_visit_id: v.checked_out_at ? null : v.id })),
      vehicles: plate.length >= 3 ? vehicles.filter((v) => v.plate.includes(plate)).map((v) => ({ ...v, unit: unitText(v.unit_id), source: 'cadastro' })) : [],
    };
  },
  unit_brief: (a) => {
    tenant(a); staff(); seed();
    const u = store.s.units.find((x) => x.id === a.p_unit) || fail('Unidade não encontrada.');
    return { id: u!.id, unit: unitText(u!.id), active: true, residents: [], parcels_waiting: store.s.packages.filter((p) => p.unit_id === u!.id && WAITING.includes(p.status)).length,
      notes: incidents.filter((i) => i.unit_id === u!.id && i.status === 'aberta' && i.category === 'recado').map((i) => ({ id: i.id, title: i.title, description: i.description })),
      passes: passes.filter((p) => p.unit_id === u!.id && status(p) === 'active').map((p) => ({ id: p.id, visitor_name: p.visitor_name, kind: p.kind, window: null, vehicle_plate: null, valid_until: p.valid_until })),
      inside: visits.filter((v) => v.unit_id === u!.id && !v.checked_out_at).map((v) => ({ id: v.id, visitor_name: v.visitor_name, checked_in_at: v.checked_in_at })),
      vehicles: vehicles.filter((v) => v.unit_id === u!.id).map((v) => ({ plate: v.plate, model: v.model, color: v.color })) };
  },
  visitor_blocked_list: (a) => { tenant(a); if (store.user.role !== 'admin') fail('Somente quem aprova cadastros vê a lista de bloqueados.'); return blocked.map((b) => ({ ...b, blocked_by_name: store.user.full_name })); },
  visitor_profile_block: (a) => {
    tenant(a); if (store.user.role !== 'admin') fail('Somente quem aprova cadastros pode bloquear ou liberar visitantes.');
    if (String(a.p_reason || '').trim().length < 5) fail('Informe o motivo (mín. 5 caracteres).');
    const i = blocked.findIndex((b) => b.id === a.p_profile);
    if (a.p_blocked && i < 0) {
      const v = visits.find((x) => `prof-${x.visitor_name.toLowerCase()}` === a.p_profile || `prof-${x.id}` === a.p_profile);
      blocked.unshift({ id: a.p_profile, full_name: v?.visitor_name || 'Visitante (exemplo)', kind: v?.kind || 'visita', company: null, document_last4: null, blocked_reason: String(a.p_reason).trim(), blocked_at: nowIso() });
    } else if (!a.p_blocked && i >= 0) blocked.splice(i, 1);
    return { id: a.p_profile, blocked: !!a.p_blocked };
  },
  vehicle_list: (a) => { tenant(a); return vehicles.filter((v) => (!a.p_unit || v.unit_id === a.p_unit) && mine(v.unit_id)).map((v) => ({ ...v, unit: unitText(v.unit_id) })); },
  vehicle_save: (a) => {
    tenant(a); if (!mine(a.p_unit)) fail('Sem permissão para cadastrar veículo nesta unidade.');
    const plate = normPlate(a.p_plate);
    if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate)) fail('Placa inválida. Use o formato AAA1A23 ou AAA1234.');
    if (vehicles.some((v) => v.plate === plate)) fail('Esta placa já está cadastrada neste condomínio.');
    const v = { id: crypto.randomUUID(), unit_id: a.p_unit, plate, model: a.p_model || null, color: a.p_color || null, owner_kind: 'morador' };
    vehicles.push(v); return { id: v.id, plate };
  },
  camera_inventory: (a) => { tenant(a); staff(); return [{ id: 'cam-demo', name: 'Câmera da entrada (exemplo)', device_type: 'camera', driver: 'onvif', vendor: 'Fabricante fictício',
    model: 'IPC-DEMO', firmware: '1.0', capabilities: ['stream'], state: 'online', homologation: 'candidate', gateway: 'Gateway da portaria (simulador)', gateway_status: 'online' }]; },
  vehicle_remove: (a) => { tenant(a); const i = vehicles.findIndex((v) => v.id === a.p_id && mine(v.unit_id)); if (i < 0) fail('Veículo não encontrado.'); vehicles.splice(i, 1); return null; },
  concierge_settings_get: (a) => { tenant(a); return cfg; },
  concierge_settings_save: (a) => { tenant(a); if (store.user.role !== 'admin') fail('Requer permissão de configurações.'); cfg = { ...cfg, ...(typeof a.p_cfg === 'string' ? JSON.parse(a.p_cfg) : a.p_cfg) }; return cfg; },
  visitor_profile_search: (a) => {
    tenant(a); staff(); seed();
    const q = String(a.p_query || '').toLowerCase();
    const seen = new Map<string, any>();
    for (const v of visits) if (!q || v.visitor_name.toLowerCase().includes(q)) {
      const k = v.visitor_name.toLowerCase(); const p = seen.get(k) || { id: `prof-${k}`, full_name: v.visitor_name, kind: v.kind, company: null, document_last4: null, blocked: false, blocked_reason: null, visits: 0, last_visit_at: v.checked_in_at, courier_id: null };
      p.visits++; seen.set(k, p);
    }
    return [...seen.values()];
  },
  visitor_entry: (a) => MODULE_HANDLERS.visitor_check_in({ ...a, p_name: a.p_name }),
  visit_parcel_candidates: (a) => {
    tenant(a); staff();
    const v = visits.find((x) => x.id === a.p_visit) || fail('Visita não encontrada.');
    return store.s.packages.filter((p) => Date.parse(p.received_at) >= Date.parse(v!.checked_in_at) - 2 * 3600_000).slice(0, 20)
      .map((p) => ({ id: p.id, carrier: p.carrier, tracking_code: p.tracking_code, received_at: p.received_at, unit: unitText(p.unit_id), linked: false }));
  },
  visit_link_parcels: (a) => { tenant(a); staff(); return { linked: (a.p_packages || []).length }; },
  incident_list: (a) => { tenant(a); staff(); return incidents.filter((i) => !a.p_status || i.status === a.p_status).map((i) => ({ ...i, unit: unitText(i.unit_id), created_by_name: store.user.full_name })); },
  incident_create: (a) => {
    tenant(a); staff();
    const dup = incidents.find((i) => i.key === a.p_idempotency_key); if (dup) return { id: dup.id, replayed: true };
    if (String(a.p_title || '').trim().length < 3) fail('Categoria, gravidade ou título inválidos.');
    const i = { id: crypto.randomUUID(), category: a.p_category, severity: a.p_severity || 'baixa', title: String(a.p_title).trim(), description: a.p_description || null, status: 'aberta', resolution: null, created_at: nowIso(), closed_at: null, unit_id: a.p_unit || null, key: a.p_idempotency_key };
    incidents.unshift(i); return { id: i.id, replayed: false };
  },
  incident_close: (a) => { tenant(a); staff(); const i = incidents.find((x) => x.id === a.p_incident && x.status === 'aberta') || fail('Ocorrência não encontrada ou já encerrada.'); i!.status = 'encerrada'; i!.resolution = a.p_resolution; i!.closed_at = nowIso(); return { id: i!.id, status: i!.status }; },
  portaria_timeline: (a) => {
    tenant(a); staff(); seed();
    const ev: any[] = [];
    for (const p of store.s.packages) {
      ev.push({ type: 'parcel_received', at: p.received_at, id: p.id, unit: unitText(p.unit_id), title: p.carrier, detail: null });
      if (p.picked_up_at) ev.push({ type: 'parcel_picked_up', at: p.picked_up_at, id: p.id, unit: unitText(p.unit_id), title: p.carrier, detail: p.picked_up_by_name });
    }
    for (const v of visits) {
      ev.push({ type: 'visit_in', at: v.checked_in_at, id: v.id, unit: unitText(v.unit_id), title: v.visitor_name, detail: `${v.kind} · ${v.method}` });
      if (v.checked_out_at) ev.push({ type: 'visit_out', at: v.checked_out_at, id: v.id, unit: unitText(v.unit_id), title: v.visitor_name, detail: v.kind });
    }
    for (const i of incidents) ev.push({ type: 'incident', at: i.created_at, id: i.id, unit: unitText(i.unit_id), title: i.title, detail: `${i.category} · ${i.severity}` });
    return ev.filter((e) => !a.p_unit || e.unit === unitText(a.p_unit)).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 300);
  },
  access_points_list: (a) => { tenant(a); staff(); return points.map((p) => ({ ...p, status: 'not_installed', device_state: null, homologation: null })); },
  access_point_save: (a) => { tenant(a); if (store.user.role !== 'admin') fail('Requer permissão de configurações.'); const p = { id: a.p_id || crypto.randomUUID(), name: a.p_name, kind: a.p_kind, location: a.p_location || null }; const i = points.findIndex((x) => x.id === p.id); if (i >= 0) points[i] = p; else points.push(p); return { id: p.id }; },
  access_point_delete: (a) => { tenant(a); if (store.user.role !== 'admin') fail('Requer permissão de configurações.'); const i = points.findIndex((x) => x.id === a.p_id); if (i >= 0) points.splice(i, 1); return null; },
  concierge_kpis: (a) => {
    tenant(a); seed();
    return { visits: visits.length, denied: 0, by_kind: {}, by_method: { qr: visits.filter((v) => v.method === 'qr').length, manual: visits.filter((v) => v.method === 'manual').length },
      passes_created: passes.length, open_incidents: incidents.filter((i) => i.status === 'aberta').length, avg_stay_minutes: null };
  },
  tenant_modules: (a) => { tenant(a); return CATALOG.map(([key, name, phase, hw, available]) => ({ key, name, description: '', phase, requires_hardware: hw, available, enabled: ON.has(key), valid_until: null })); },
  visitor_list: (a) => {
    tenant(a); seed();
    const row = <T extends { unit_id: string }>(x: T) => ({ ...x, unit: unitText(x.unit_id) });
    return {
      passes: passes.filter((p) => mine(p.unit_id)).map((p) => { const { qr: _q, ...rest } = row(p); return { ...rest, status: status(p) }; }),
      visits: visits.filter((v) => mine(v.unit_id)).map(row),
    };
  },
  visitor_pass_create: (a) => {
    tenant(a); seed();
    if (!mine(a.p_unit)) fail('Sem permissão para convidar para esta unidade.');
    if (String(a.p_name || '').trim().length < 2) fail('Informe o nome do visitante.');
    const p: Pass = { id: crypto.randomUUID(), unit_id: a.p_unit, visitor_name: String(a.p_name).trim(), kind: a.p_kind || 'visita', notes: a.p_notes || null,
      valid_from: a.p_valid_from || nowIso(), valid_until: a.p_valid_until || hours(24), uses: 0, max_uses: a.p_max_uses || 1, status: 'active',
      qr: `PV1.${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}` };
    if (Date.parse(p.valid_until) <= Date.parse(p.valid_from)) fail('A validade precisa terminar depois do início.');
    passes.unshift(p);
    return { id: p.id, qr: p.qr, valid_from: p.valid_from, valid_until: p.valid_until };
  },
  visitor_pass_revoke: (a) => { tenant(a); const p = passes.find((x) => x.id === a.p_pass) || fail('Convite não encontrado.'); if (!mine(p!.unit_id)) fail('Sem permissão.'); p!.status = 'revoked'; return null; },
  visitor_pass_lookup: (a) => {
    tenant(a); staff(); seed();
    const p = passes.find((x) => x.qr === String(a.p_qr || '').trim()) || fail('Convite não reconhecido neste condomínio.');
    return { ...p, unit: unitText(p!.unit_id), status: Date.parse(p!.valid_from) > Date.now() ? 'not_yet' : status(p!), document_last4: null, qr: undefined };
  },
  visitor_check_in: (a) => {
    tenant(a); staff(); seed();
    const dup = visits.find((v) => v.key === a.p_idempotency_key);
    if (dup) return { id: dup.id, replayed: true, unit_id: dup.unit_id };
    let v: Visit;
    if (a.p_qr) {
      const p = passes.find((x) => x.qr === String(a.p_qr).trim()) || fail('Convite não reconhecido neste condomínio.');
      const s = status(p!);
      if (s !== 'active') fail(s === 'revoked' ? 'Convite revogado pelo morador.' : s === 'expired' ? 'Convite expirado.' : 'Convite já utilizado.');
      p!.uses++;
      v = { id: crypto.randomUUID(), pass_id: p!.id, unit_id: p!.unit_id, visitor_name: p!.visitor_name, kind: p!.kind, method: 'qr', authorized_by_name: null, checked_in_at: nowIso(), checked_out_at: null, key: a.p_idempotency_key };
    } else {
      if (!a.p_unit) fail('Selecione a unidade.');
      if (String(a.p_name || '').trim().length < 2) fail('Informe o nome do visitante.');
      if (String(a.p_authorized_by || '').trim().length < 2) fail('Informe quem autorizou a entrada.');
      v = { id: crypto.randomUUID(), pass_id: null, unit_id: a.p_unit, visitor_name: String(a.p_name).trim(), kind: a.p_kind || 'visita', method: 'manual', authorized_by_name: String(a.p_authorized_by).trim(), checked_in_at: nowIso(), checked_out_at: null, key: a.p_idempotency_key };
    }
    visits.unshift(v);
    return { id: v.id, replayed: false, unit_id: v.unit_id, visitor_name: v.visitor_name, method: v.method };
  },
  visitor_check_out: (a) => { tenant(a); staff(); const v = visits.find((x) => x.id === a.p_visit) || fail('Visita não encontrada.'); v!.checked_out_at ||= nowIso(); return { id: v!.id, checked_out_at: v!.checked_out_at }; },
  concierge_overview: (a) => {
    tenant(a); staff(); seed();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const pk = store.s.packages;
    return {
      parcels: { waiting: pk.filter((p) => WAITING.includes(p.status)).length, received_today: pk.filter((p) => Date.parse(p.received_at) >= +today).length,
        picked_today: pk.filter((p) => p.picked_up_at && Date.parse(p.picked_up_at) >= +today).length },
      visitors: { expected_today: passes.filter((p) => status(p) === 'active').length, inside: visits.filter((v) => !v.checked_out_at).length },
      gateways: [{ id: 'demo-gw', name: 'Gateway da portaria (simulador)', kind: 'simulator', status: 'online', last_seen_at: nowIso(), devices: 2 }],
      modules: { visitors: true, cctv: true, access_control: true },
    };
  },
};
