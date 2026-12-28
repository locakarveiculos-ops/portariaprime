import { store, uid } from './store';
import { fail, tenant, type Handler } from './rpc';

/**
 * Áreas da entrega 51 na /demonstracao. As amostras saem do banco real em memória (scripts/ops-demo-samples.mjs) com dados
 * fictícios e só são carregadas ao abrir uma área. Ação muda a situação na tela e nada mais: sem aviso, cobrança ou equipamento.
 */
export const OPS_CATALOG = [
  ['sites', 'Setores e guaritas', 'P1', false, true], ['setup_guide', 'Entrada em operação', 'P1', false, true], ['occupancy', 'Ocupantes e delegações', 'P1', false, true], ['portaria_plus', 'Portaria avançada', 'P1', false, true],
  ['notice_recovery', 'Recuperação de avisos', 'P1', false, true], ['parcel_inventory', 'Inventário de volumes', 'P2', false, true], ['custody', 'Chaves e achados', 'P2', false, true], ['patrol', 'Rondas e emergência', 'P2', false, true],
  ['unattended', 'Entrada sem porteiro', 'P1', false, true], ['booking', 'Agenda e reservas', 'P2', false, true], ['business', 'Empresas e crachás', 'P2', false, true], ['lodging', 'Temporada e hospedagem', 'P2', false, true],
  ['documents', 'Documentos', 'P2', false, true], ['maintenance', 'Manutenção e ativos', 'P2', false, true], ['condo_finance', 'Financeiro do condomínio', 'P2', false, true], ['assembly', 'Assembleias e enquetes', 'P3', false, true],
  ['community', 'Convivência', 'P3', false, true], ['continuity', 'Continuidade e saúde', 'P1', false, true], ['privacy_desk', 'Pedidos de privacidade', 'P1', false, true], ['integrations', 'Integrações', 'P2', false, true], ['biometrics', 'Biometria opcional', 'P3', true, true],
] as const;

type Sample = { at: string; views: Record<string, Record<string, any>>; sites: Record<string, any>; diagnostics: any; access: any };
let loading: Promise<Sample> | null = null;
const ISO = /"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[^"]*)"/g, DAY = /"(\d{4}-\d{2}-\d{2})"/g;
/** As datas da amostra andam junto com o relógio de quem assiste. */
const load = () => (loading ??= import('./ops-samples.json').then((m) => {
  const raw = m.default as unknown as Sample, shift = Date.now() - Date.parse(raw.at), days = Math.round(shift / 864e5);
  return JSON.parse(JSON.stringify(raw).replace(ISO, (_, d) => { const t = Date.parse(d), near = Math.abs(t - Date.parse(raw.at)) < 432e5; return `"${new Date(t + (near ? shift : days * 864e5)).toISOString()}"`; }).replace(DAY, (_, d) => `"${new Date(Date.parse(d + 'T12:00:00Z') + days * 864e5).toISOString().slice(0, 10)}"`));
}));
const NEXT: Record<string, string> = { ack: 'em_atendimento', accept: 'em_atendimento', resolve: 'resolvido', close: 'encerrada', cancel: 'cancelada', approve: 'aprovada', deny: 'negada', revoke: 'revogada', end: 'encerrada', finish: 'concluida', give_back: 'disponivel', lend: 'emprestado', leave: 'livre', pause: 'pausada', resume: 'ativa', reconcile: 'conciliada', discard: 'descartado', provider_revoke: 'revogada', revoke_delegation: 'revogada' };
/** Procura o registro em qualquer lista da área e muda só a situação mostrada. */
function touch(node: any, id: string, patch: any) {
  if (Array.isArray(node)) node.forEach((x) => touch(x, id, patch));
  else if (node && typeof node === 'object') { if (node.id === id && 'state' in node) Object.assign(node, patch); else Object.values(node).forEach((x) => touch(x, id, patch)); }
}
const role = () => store.user.role;
export const OPS_HANDLERS: Record<string, Handler> = {
  ops_view: async (a) => {
    tenant(a); const s = await load(), v = s.views[a.p_area]?.[role()];
    if (!v || typeof v === 'string') fail(v || 'Sem permissão para esta área.');
    if (a.p_area === 'sites' && a.p_args?.unit_id) return s.sites[({ [uid(1)]: 'a101', [uid(2)]: 'a102', [uid(5)]: 'b101' } as Record<string, string>)[a.p_args.unit_id] || 'a101'];
    if (a.p_area === 'devices' && a.p_args?.device_id) return { from: a.p_args.from, until: a.p_args.until, ranges: [], gaps: [] };
    return structuredClone(v);
  },
  ops_do: async (a) => {
    tenant(a); const s = await load(); if (!s.views[a.p_area]?.[role()] && a.p_area !== 'setup') fail('Sem permissão para esta área.');
    const id = a.p_data?.id || a.p_request, state = NEXT[a.p_action];
    if (state) for (const v of Object.values(s.views[a.p_area] || {})) touch(v, id, { state });
    if (a.p_action === 'preview' || a.p_action === 'commit') { const lines = (a.p_data.rows || []).map((r: any, i: number) => ({ line: r.line ?? i + 1, name: r.full_name, unit: '', result: 'nova' })); return { id: a.p_action === 'commit' ? a.p_request : null, changed: lines.length, counts: { nova: lines.length }, lines }; }
    return { id, state: state || 'registrado', results: (a.p_data?.notes || []).map((n: any) => ({ id: n.id, state: 'conferir' })) };
  },
  module_diagnostics: async (a) => { tenant(a); if (role() !== 'admin') fail('Sem permissão.'); return structuredClone((await load()).diagnostics); },
  module_configure: async (a) => { tenant(a); if (role() !== 'admin') fail('Sem permissão.'); const d = (await load()).diagnostics, m = d.modules.find((x: any) => x.key === a.p_module); if (a.p_member) { const p = d.team.find((x: any) => x.id === a.p_member); p.denied = a.p_deny ? [...p.denied, a.p_module] : p.denied.filter((k: string) => k !== a.p_module); } else if (m) Object.assign(m, { paused: !!a.p_paused, enabled: !a.p_paused }); return { ok: true }; },
  tenant_access_view: async (a) => { tenant(a); if (role() !== 'admin') fail('Sem permissão.'); return structuredClone((await load()).access); },
  tenant_access_do: (a) => { tenant(a); return { id: a.p_request, state: 'registrado' }; },
  ptz_control: () => fail('Sem movimento real na demonstração.'),
};
