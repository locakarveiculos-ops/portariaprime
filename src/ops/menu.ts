/**
 * Catálogo leve das áreas da equipe e do morador: decide só o que o menu mostra, sem carregar as telas.
 * who: a = administração, p = portaria, m = morador. Chave, módulo, público, permissão e nome são conferidos por teste contra o índice.
 */
import type { TenantState } from '../lib/tenant';

/** Grupos do menu, por tarefa. A ordem é a do menu. */
export const NAV_GROUPS = [['atendimento', 'Atendimento'], ['plantao', 'Plantão'], ['seguranca', 'Segurança'], ['comunidade', 'Comunidade e agenda'], ['gestao', 'Gestão'], ['apoio', 'Configuração e apoio']] as const;
export type NavGroupId = (typeof NAV_GROUPS)[number][0];
/** `main`: destino frequente, com item próprio no menu. Os demais ficam em “Mais em …” e em Todas as áreas. */
export interface AreaLink { key: string; module: string; who: string; perm?: 'settings' | 'approve' | 'team'; title: string; group: NavGroupId; main?: boolean }

export const AREA_LINKS: AreaLink[] = [
  { key: 'entradas', module: 'portaria_plus', who: 'ap', title: 'Entradas e prestadores', group: 'atendimento', main: true },
  { key: 'autorizar-visitas', module: 'portaria_plus', who: 'm', title: 'Autorizar visitas', group: 'atendimento' },
  { key: 'balcao', module: 'portaria_plus', who: 'ap', title: 'Atendimento no balcão', group: 'atendimento' },
  { key: 'garagem', module: 'garage', who: 'apm', title: 'Vagas e veículos', group: 'atendimento' },
  { key: 'inventario', module: 'parcel_inventory', who: 'ap', title: 'Inventário e armários', group: 'atendimento' },
  { key: 'contestacoes', module: 'portaria_plus', who: 'apm', title: 'Contestações de encomendas', group: 'atendimento' },
  { key: 'avisos-falhos', module: 'notice_recovery', who: 'ap', title: 'Recuperação de avisos', group: 'atendimento' },
  { key: 'sem-porteiro', module: 'unattended', who: 'ap', title: 'Entrada sem porteiro', group: 'atendimento' },
  { key: 'plantao', module: 'portaria_plus', who: 'ap', title: 'Passagem de plantão', group: 'plantao', main: true },
  { key: 'rondas', module: 'patrol', who: 'ap', title: 'Rondas e emergência', group: 'plantao', main: true },
  { key: 'ocorrencias', module: 'portaria_plus', who: 'ap', title: 'Ocorrências e pedidos', group: 'plantao' },
  { key: 'meus-pedidos', module: 'portaria_plus', who: 'm', title: 'Meus pedidos', group: 'plantao' },
  { key: 'chaves', module: 'custody', who: 'ap', title: 'Chaves e achados', group: 'plantao' },
  { key: 'alertas', module: 'continuity', who: 'ap', title: 'Alertas e plantão', group: 'plantao' },
  { key: 'contingencia', module: 'continuity', who: 'ap', title: 'Contingência', group: 'plantao' },
  { key: 'mapa', module: 'cctv', who: 'ap', title: 'Mapa e equipamentos', group: 'seguranca' },
  { key: 'passagens', module: 'access_control', who: 'ap', title: 'Passagens e leitores', group: 'seguranca' },
  { key: 'interfone-contingencia', module: 'intercom', who: 'ap', title: 'Contingência do interfone', group: 'seguranca' },
  { key: 'teste-interfone', module: 'intercom', who: 'm', title: 'Testar interfone', group: 'seguranca' },
  { key: 'central-atendimento', module: 'remote_operations', who: 'ap', title: 'Supervisão da central', group: 'seguranca' },
  { key: 'biometria', module: 'biometrics', who: 'apm', title: 'Biometria opcional', group: 'seguranca' },
  { key: 'agenda', module: 'booking', who: 'apm', title: 'Agenda e reservas', group: 'comunidade', main: true },
  { key: 'ocupantes', module: 'occupancy', who: 'am', title: 'Ocupantes e delegações', group: 'comunidade' },
  { key: 'empresas', module: 'business', who: 'apm', title: 'Empresas e crachás', group: 'comunidade' },
  { key: 'temporada', module: 'lodging', who: 'apm', title: 'Temporada', group: 'comunidade' },
  { key: 'convivencia', module: 'community', who: 'apm', title: 'Convivência', group: 'comunidade' },
  { key: 'documentos', module: 'documents', who: 'apm', title: 'Documentos', group: 'gestao' },
  { key: 'manutencao', module: 'maintenance', who: 'ap', title: 'Manutenção', group: 'gestao' },
  { key: 'financeiro', module: 'condo_finance', who: 'am', title: 'Financeiro do condomínio', group: 'gestao' },
  { key: 'assembleias', module: 'assembly', who: 'am', title: 'Assembleias e enquetes', group: 'gestao' },
  { key: 'indicadores', module: 'analytics_ai', who: 'a', title: 'Indicadores e custos', group: 'gestao' },
  { key: 'privacidade', module: 'privacy_desk', who: 'apm', title: 'Pedidos de privacidade', group: 'gestao' },
  { key: 'implantacao', module: 'setup_guide', who: 'ap', title: 'Entrada em operação', group: 'apoio' },
  { key: 'importacao', module: 'setup_guide', who: 'a', perm: 'approve', title: 'Importar moradores', group: 'apoio' },
  { key: 'setores', module: 'sites', who: 'ap', title: 'Setores e guaritas', group: 'apoio' },
  { key: 'integracoes', module: 'integrations', who: 'a', perm: 'settings', title: 'Integrações', group: 'apoio' },
  { key: 'saude', module: 'continuity', who: 'ap', title: 'Saúde da operação', group: 'apoio' },
  // Entrega 75
  { key: 'recibo-lote', module: 'batch_receipt', who: 'ap', title: 'Recibo de lote', group: 'atendimento' },
  { key: 'estou-chegando', module: 'pickup_eta', who: 'apm', title: 'Estou chegando', group: 'atendimento' },
  { key: 'etiqueta-conferida', module: 'label_check', who: 'ap', title: 'Etiqueta conferida', group: 'atendimento' },
  { key: 'pre-aviso', module: 'pre_alert', who: 'apm', title: 'Pré-aviso de encomenda', group: 'atendimento' },
  { key: 'reunioes', module: 'meeting_desk', who: 'apm', title: 'Recepção de reuniões', group: 'atendimento' },
  { key: 'fila-docas', module: 'dock_queue', who: 'ap', title: 'Fila de docas', group: 'atendimento' },
  { key: 'ajuda-humana', module: 'assisted_help', who: 'apm', title: 'Ajuda com retorno', group: 'atendimento' },
  { key: 'resumo-turno', module: 'shift_digest', who: 'ap', title: 'Resumo do turno', group: 'plantao' },
  { key: 'credencial-tarefa', module: 'task_credential', who: 'ap', title: 'Credencial de tarefa', group: 'seguranca' },
  { key: 'meu-dia', module: 'my_day', who: 'm', title: 'Meu dia', group: 'comunidade' },
  { key: 'guia-chegada', module: 'arrival_guide', who: 'apm', title: 'Guia de chegada', group: 'comunidade' },
  { key: 'eventos', module: 'event_planner', who: 'apm', title: 'Evento, vagas e mudança', group: 'comunidade' },
  { key: 'calendario-temporada', module: 'calendar_review', who: 'apm', title: 'Calendário de temporada', group: 'comunidade' },
  { key: 'regimento', module: 'rules_assistant', who: 'apm', title: 'Consulta ao regimento', group: 'comunidade' },
  { key: 'previsao-lotacao', module: 'capacity_forecast', who: 'a', title: 'Previsão de lotação', group: 'gestao' },
  { key: 'simulador-regras', module: 'rule_simulator', who: 'a', title: 'Simulador de regras', group: 'gestao' },
  { key: 'desvio-consumo', module: 'consumption_watch', who: 'ap', title: 'Desvio de consumo', group: 'gestao' },
  { key: 'resultado', module: 'rollout_results', who: 'a', title: 'Implantação e resultado', group: 'gestao' },
  { key: 'laudo-instalacao', module: 'site_survey', who: 'a', title: 'Diagnóstico de instalação', group: 'apoio' },
  { key: 'painel-continuidade', module: 'continuity_board', who: 'a', title: 'Painel de continuidade', group: 'apoio' },
];
type Who = Pick<TenantState, 'hasModule' | 'link'> & Partial<Pick<TenantState, 'can'>>;
export const areaLinksFor = (t: Who) => AREA_LINKS.filter((l) => l.who.includes(t.link.role[0]) && t.hasModule(l.module) && (!l.perm || !!t.can?.(l.perm)));
export const areaGroup = (key: string) => AREA_LINKS.find((l) => l.key === key)?.group;
/** Público de cada módulo: some do menu quem não tem nenhuma área para o papel. */
export const MENU: Record<string, string> = AREA_LINKS.reduce<Record<string, string>>((m, l) => ({ ...m, [l.module]: [...new Set((m[l.module] || '') + l.who)].join('') }), {});
export const hasOps = (t: Pick<TenantState, 'hasModule' | 'link'>) => Object.entries(MENU).some(([m, r]) => r.includes(t.link.role[0]) && t.hasModule(m));
