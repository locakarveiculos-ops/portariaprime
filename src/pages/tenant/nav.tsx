/**
 * Menu da portaria e do síndico, organizado por tarefa. Fonte única dos itens, do estado ativo e dos atalhos do celular.
 * Só decide o que aparece: contrato, papel e permissão continuam conferidos na rota, na tela e no banco.
 */
import { useState } from 'react';
import { ChartNoAxesCombined, CircleHelp, ConciergeBell, DoorClosed, Headset, History, LayoutDashboard, Megaphone, MessageCircleMore, NotebookPen, PackageOpen, Settings2, ShieldCheck, Ticket, Truck, UsersRound } from 'lucide-react';
import { DEMO } from '../../demo/mode';
import { useQuery } from '../../lib/router';
import type { TenantState } from '../../lib/tenant';

/** Grupos do menu, por tarefa. A ordem é a do menu. */
const NAV_GROUPS = [['atendimento', 'Atendimento'], ['plantao', 'Plantão'], ['seguranca', 'Segurança'], ['comunidade', 'Comunidade'], ['gestao', 'Gestão'], ['apoio', 'Configuração e apoio']] as const;
type NavGroupId = (typeof NAV_GROUPS)[number][0];

export interface NavItem { id: string; href: string; label: string; icon: React.ElementType; active: boolean; badge?: number; name?: string }
export interface NavGroup { id: string; title: string; items: NavItem[]; open: boolean; onToggle?: () => void }

/** Seções de Visitantes com endereço próprio: chave da URL, módulo além de Visitantes. */
export const VISIT_SECTIONS = {
  convites: { title: 'Convites' }, ocorrencias: { title: 'Ocorrências', module: 'incident' }, historico: { title: 'Histórico de acessos', module: 'concierge' },
  acessos: { title: 'Portões e câmeras', module: 'concierge' },
} as const;
export type VisitSection = keyof typeof VISIT_SECTIONS;
/** Seção pedida na URL, se existir e for permitida; senão, o atendimento (“agora”). */
export function visitSection(aba: string | null, t: Pick<TenantState, 'hasModule'>): VisitSection | 'agora' {
  const s = VISIT_SECTIONS[aba as VisitSection] as { module?: string } | undefined;
  return s && (!s.module || t.hasModule(s.module)) ? (aba as VisitSection) : 'agora';
}

/** Até aqui o menu inteiro cabe na tela; acima disso os grupos passam a abrir e fechar. */
const COMPACT = 18;

export function useNav(t: TenantState, area: string, pending: number) {
  const aba = useQuery('aba'), [moved, setMoved] = useState<Record<string, boolean>>({});
  const base = `/c/${t.tenant.slug}`, admin = t.link.role === 'admin', staff = t.isStaff, visits = staff && t.hasModule('visitors'), section = visitSection(aba, t);
  const go = (id: string, label: string, icon: React.ElementType, show: boolean, x: { path?: string; active?: boolean; badge?: number } = {}): NavItem | false => show && {
    id, href: `${base}/${x.path || id}`, label, icon, active: x.active ?? area === id, badge: x.badge || undefined, name: x.badge ? `${label} (${x.badge} pendente${x.badge > 1 ? 's' : ''})` : undefined };
  const visit = (id: VisitSection, icon: React.ElementType) => { const s = VISIT_SECTIONS[id]; return go(id, s.title, icon, visits && visitSection(id, t) === id, { path: `visitantes?aba=${id}`, active: area === 'visitantes' && section === id }); };
  const items: Record<NavGroupId, (NavItem | false)[]> = {
    atendimento: [
      go('central', 'Central da portaria', ConciergeBell, staff && t.hasModule('concierge')),
      go('portaria', 'Encomendas', PackageOpen, staff, { active: area === 'portaria' || area === 'totem-equipe' }),
      go('visitantes', 'Visitantes', UsersRound, visits, { active: area === 'visitantes' && section === 'agora' }),
      visit('convites', Ticket),
    ],
    plantao: [visit('ocorrencias', NotebookPen), !admin && visit('historico', History)],
    seguranca: [visit('acessos', DoorClosed)],
    comunidade: [
      go('pessoas', 'Unidades e moradores', UsersRound, t.can('approve') || admin, { badge: pending }),
      go('comunicados', 'Comunicados', Megaphone, t.can('settings') || t.can('approve')),
      go('conversas', 'Conversas do WhatsApp', MessageCircleMore, t.can('settings') && (DEMO || !!t.overview?.entitlements?.feature_whatsapp)),
    ],
    gestao: [
      go('relatorios', 'Relatórios', ChartNoAxesCombined, admin), admin && visit('historico', History),
      go('entregadores', 'Entregadores', Truck, admin), go('auditoria-portaria', 'Auditoria da portaria', ShieldCheck, t.can('team')),
    ],
    apoio: [
      go('configuracoes', 'Configurações', Settings2, t.can('settings') || t.can('billing') || t.can('team'), { active: area === 'configuracoes' || area === 'assinatura' }),
      go('suporte', 'Suporte', Headset, staff), go('ajuda', 'Ajuda', CircleHelp, true),
    ],
  };
  const home = go('painel', 'Visão geral', LayoutDashboard, admin), list = NAV_GROUPS.map(([id, title]) => ({ id: id as string, title: title as string, items: items[id].filter(Boolean) as NavItem[] })).filter((x) => x.items.length);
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
