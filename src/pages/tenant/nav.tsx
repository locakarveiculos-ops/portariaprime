/**
 * Menu da portaria e do síndico, organizado por tarefa. Fonte única dos itens, do estado ativo e dos atalhos do celular.
 * Só decide o que aparece: contrato, papel e permissão continuam conferidos na rota, na tela e no banco.
 */
import { useState } from 'react';
import { Activity, CalendarClock, ChartNoAxesCombined, CircleHelp, ClipboardCheck, ConciergeBell, DoorClosed, Ellipsis, Headset, History, KeyRound, LayoutDashboard, LayoutGrid, Megaphone, MessageCircleMore, NotebookPen, PackageOpen, Phone, Radio, Route, Settings2, ShieldBan, ShieldCheck, Ticket, Truck, UserCog, UsersRound, Video } from 'lucide-react';
import { DEMO } from '../../demo/mode';
import { useQuery } from '../../lib/router';
import type { TenantState } from '../../lib/tenant';
import { areaGroup, areaLinksFor, hasOps, NAV_GROUPS, type NavGroupId } from '../../ops/menu';

export interface NavItem { id: string; href: string; label: string; icon: React.ElementType; active: boolean; badge?: number; name?: string }
export interface NavGroup { id: string; title: string; items: NavItem[]; open: boolean; onToggle?: () => void }

/** Seções de Visitantes com endereço próprio: chave da URL, módulo além de Visitantes e permissão. */
export const VISIT_SECTIONS = {
  convites: { title: 'Convites' }, ocorrencias: { title: 'Ocorrências', module: 'incident' }, historico: { title: 'Histórico de acessos', module: 'concierge' },
  acessos: { title: 'Portões e câmeras', module: 'concierge' }, bloqueios: { title: 'Pessoas bloqueadas', perm: 'approve' as const },
} as const;
export type VisitSection = keyof typeof VISIT_SECTIONS;
/** Seção pedida na URL, se existir e for permitida; senão, o atendimento (“agora”). */
export function visitSection(aba: string | null, t: Pick<TenantState, 'hasModule' | 'can'>): VisitSection | 'agora' {
  const s = VISIT_SECTIONS[aba as VisitSection] as { module?: string; perm?: 'approve' } | undefined;
  return s && (!s.module || t.hasModule(s.module)) && (!s.perm || t.can(s.perm)) ? (aba as VisitSection) : 'agora';
}

/** Até aqui o menu inteiro cabe na tela; acima disso os grupos passam a abrir e fechar. */
const COMPACT = 15;
const ICONS: Record<string, React.ElementType> = { entradas: UserCog, plantao: ClipboardCheck, rondas: Route, agenda: CalendarClock };

export function useNav(t: TenantState, area: string, pending: number) {
  const aba = useQuery('aba'), a = useQuery('a'), g = useQuery('grupo'), [moved, setMoved] = useState<Record<string, boolean>>({});
  const base = `/c/${t.tenant.slug}`, admin = t.link.role === 'admin', staff = t.isStaff, ops = areaLinksFor(t), visits = staff && t.hasModule('visitors'), section = visitSection(aba, t);
  const go = (id: string, label: string, icon: React.ElementType, show: boolean, x: { path?: string; active?: boolean; badge?: number } = {}): NavItem | false => show && {
    id, href: `${base}/${x.path || id}`, label, icon, active: x.active ?? area === id, badge: x.badge || undefined, name: x.badge ? `${label} (${x.badge} pendente${x.badge > 1 ? 's' : ''})` : undefined };
  const visit = (id: VisitSection, icon: React.ElementType) => { const s = VISIT_SECTIONS[id]; return go(id, s.title, icon, visits && visitSection(id, t) === id, { path: `visitantes?aba=${id}`, active: area === 'visitantes' && section === id }); };
  const main = (key: string) => { const l = ops.find((x) => x.key === key && x.main); return l ? go(key, l.title, ICONS[key], true, { path: `areas?a=${key}`, active: area === 'areas' && a === key }) : false; };
  const rest = (group: NavGroupId, title: string) => go(`mais-${group}`, `Mais em ${title}`, Ellipsis, staff && ops.some((l) => l.group === group && !l.main), { path: `areas?grupo=${group}`,
    active: area === 'areas' && (a ? areaGroup(a) === group && !ops.find((l) => l.key === a)?.main : g === group) });
  const items: Record<NavGroupId, (NavItem | false)[]> = {
    atendimento: [
      go('central', 'Central da portaria', ConciergeBell, staff && t.hasModule('concierge')),
      go('portaria', 'Encomendas', PackageOpen, staff, { active: area === 'portaria' || area === 'totem-equipe' }),
      go('visitantes', 'Visitantes', UsersRound, visits, { active: area === 'visitantes' && section === 'agora' }),
      visit('convites', Ticket), main('entradas'),
    ],
    plantao: [main('plantao'), visit('ocorrencias', NotebookPen), main('rondas'), !admin && visit('historico', History)],
    seguranca: [
      go('cameras', 'Câmeras', Video, staff && t.hasModule('cctv')), visit('acessos', DoorClosed),
      go('controle-acesso', 'Controle de acesso', KeyRound, staff && t.hasModule('access_control')),
      go('interfonia', 'Interfonia', Phone, staff && t.hasModule('intercom')),
      go('central-remota', 'Central remota', Radio, staff && t.hasModule('remote_operations')), visit('bloqueios', ShieldBan),
    ],
    comunidade: [
      go('pessoas', 'Unidades e moradores', UsersRound, t.can('approve') || admin, { badge: pending }),
      go('comunicados', 'Comunicados', Megaphone, t.can('settings') || t.can('approve')),
      go('conversas', 'Conversas do WhatsApp', MessageCircleMore, t.can('settings') && (DEMO || !!t.overview?.entitlements?.feature_whatsapp)), main('agenda'),
    ],
    gestao: [
      go('relatorios', 'Relatórios', ChartNoAxesCombined, admin), admin && visit('historico', History),
      go('entregadores', 'Entregadores', Truck, admin), go('auditoria-portaria', 'Auditoria da portaria', ShieldCheck, t.can('team')),
      go('inteligencia', 'Inteligência', Activity, admin && t.hasModule('analytics_ai')),
    ],
    apoio: [
      go('areas', 'Todas as áreas', LayoutGrid, staff && hasOps(t), { active: area === 'areas' && !a && !g }),
      go('configuracoes', 'Configurações', Settings2, t.can('settings') || t.can('billing') || t.can('team'), { active: area === 'configuracoes' || area === 'assinatura' }),
      go('suporte', 'Suporte', Headset, staff), go('ajuda', 'Ajuda', CircleHelp, true),
    ],
  };
  const home = go('painel', 'Visão geral', LayoutDashboard, admin), list = NAV_GROUPS.map(([id, title]) => ({ id: id as string, title: title as string, items: [...items[id], rest(id, title)].filter(Boolean) as NavItem[] })).filter((x) => x.items.length);
  const all = [...(home ? [home] : []), ...list.flatMap((x) => x.items)], fold = all.length > COMPACT;
  const groups: NavGroup[] = [...(home ? [{ id: 'inicio', title: '', items: [home], open: true }] : []), ...list.map((x) => {
    const open = !fold || (moved[x.id] ?? (x.id === 'atendimento' || x.id === 'plantao' || x.items.some((i) => i.active)));
    return { ...x, open, onToggle: fold ? () => setMoved((m) => ({ ...m, [x.id]: !open })) : undefined };
  })];
  // Celular: até quatro destinos frequentes; “Mais” abre o menu completo.
  const order = admin ? ['painel', 'portaria', 'visitantes', 'pessoas', 'relatorios', 'suporte', 'ajuda'] : ['central', 'portaria', 'visitantes', 'convites', 'suporte', 'ajuda'];
  const tabs = order.map((id) => all.find((i) => i.id === id)).filter(Boolean).slice(0, 4) as NavItem[];
  return { groups, tabs };
}
