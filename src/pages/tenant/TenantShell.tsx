import { PushPermissionNotice } from '../../components/PushToggle';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Incoming } from './operations/Incoming';
import { hasOps } from '../../ops/menu';
import { Video, Phone, KeyRound, Radio, Activity, Building2, LayoutGrid, ChartNoAxesCombined, CircleHelp, CircleUser, ConciergeBell, DoorOpen, Headset, HelpCircle, LayoutDashboard, LogOut, Megaphone, MessageCircleMore, PackageOpen, Settings2, Shield, ShieldCheck, Smartphone, Truck, UsersRound } from 'lucide-react';
import { AppearanceButton } from '../../components/Appearance';
import { useSession } from '../../lib/session';
import { useRealtime, useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { supabase } from '../../lib/supabase';
import { navigate, onLink } from '../../lib/router';
import { publicLogoUrl } from '../../lib/theme';
import { DEMO } from '../../demo/mode';
import { Alert } from '../../components/ui';
import { ContractNotice } from './ContractNotice';
import { NotificationBell } from '../../components/NotificationBell';
import { ShiftCountdown } from '../../components/ShiftCountdown';
import { useTour } from '../../components/TourGuide';
import { articleFor } from '../../lib/help';
import { loadProgress, saveProgress, toursFor } from '../../lib/tours';
import { AtlanticoShell } from './atlantico/AtlanticoShell';
import { PrimeItem, PrimeShell } from '../prime/PrimeShell';

const GROUPS = ['Operação', 'Comunidade', 'Gestão'];
export interface NavItem { area: string; label: string; icon: React.ElementType; show: boolean; match?: string[]; badge?: number; group?: string }

/** Solicitações de cadastro pendentes (só quem aprova); atualiza com o aviso em tempo real e ao voltar à tela. */
function usePendingAccess(tenantId: string, enabled: boolean) {
  const [n, setN] = useState(0);
  const load = useCallback(() => {
    if (enabled) void supabase.rpc('access_requests_pending_count', { p_tenant: tenantId }).then(({ data }) => setN(Number(data) || 0));
  }, [tenantId, enabled]);
  useEffect(() => { load(); addEventListener('pp:access-requests', load); return () => removeEventListener('pp:access-requests', load); }, [load]);
  useRealtime('notifications', tenantId, load);
  useRefreshWhileVisible(load, 60000);
  return n;
}

/** Áreas dos módulos opcionais: ficam na lateral e em “Mais”, sem tirar do porteiro os atalhos da barra do celular. */
const MODULE_AREAS = ['areas', 'cameras', 'controle-acesso', 'interfonia', 'central-remota', 'inteligencia'];
const TITLES: Record<string, string> = {
  areas: 'Todas as áreas',
  cameras: 'Câmeras', 'controle-acesso': 'Controle de acesso', interfonia: 'Interfonia', 'central-remota': 'Central remota', inteligencia: 'Inteligência',
  painel: 'Visão geral', portaria: 'Encomendas', 'totem-equipe': 'Totem da portaria', pessoas: 'Unidades e moradores', relatorios: 'Relatórios', entregadores: 'Entregadores', conversas: 'Conversas do WhatsApp', visitantes: 'Visitantes', central: 'Central da portaria',
  'auditoria-portaria': 'Auditoria da portaria',
  configuracoes: 'Configurações', assinatura: 'Plano e assinatura', suporte: 'Suporte', ajuda: 'Ajuda', morador: 'Minhas encomendas', avisos: 'Notificações',
  aplicativo: 'Meu aplicativo e notificações', comprovante: 'Comprovante',
};

/** “Ajuda desta tela” + oferta do tutorial no primeiro acesso à área (sem obrigar). */
export type ScreenHelpState = ReturnType<typeof useScreenHelp>;
function useScreenHelp(area: string, base: string) {
  const t = useTenant();
  const { ctx } = useSession();
  const { start, running } = useTour();
  const role = t.link.role;
  const article = articleFor(area, role);
  const tour = toursFor(role, (p) => t.can(p as any), t.hasModule).find((x) => x.steps[0].area === area);
  const [progress, setProgress] = useState(() => loadProgress(ctx!.user_id, t.tenant.id));
  const shown = area === 'ajuda' || !article ? null : article;
  return {
    article: shown, offer: !!shown && !!tour && progress[tour.id] === undefined && !running,
    accept: () => start(tour!, base, ctx!.user_id, t.tenant.id),
    dismiss: () => { saveProgress(ctx!.user_id, t.tenant.id, tour!.id, 'skipped'); setProgress(loadProgress(ctx!.user_id, t.tenant.id)); },
  };
}

function TutorialOffer({ help }: { help: ScreenHelpState }) {
  if (!help.offer) return null;
  return (
    <div className="pr-offer">
      <span>Primeira vez aqui?</span>
      <button className="font-semibold underline min-h-9" onClick={help.accept}>Fazer o tutorial</button>
      <button className="text-muted underline min-h-9" onClick={help.dismiss}>Agora não</button>
    </div>
  );
}

function loadCollapsed() { try { return localStorage.getItem('pp_nav_collapsed') === '1'; } catch { return false; } }

/** Menu da conta: app deste aparelho, troca de condomínio, administração global (se houver), sair. */
function AccountMenu({ base }: { base: string }) {
  const t = useTenant();
  const { ctx, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const others = Array.from(new Map((ctx?.tenants || []).filter((x) => x.tenant_id !== t.link.tenant_id).map((x) => [x.tenant_id, x])).values());
  const item = 'flex items-center gap-2 w-full text-left rounded-lg px-3 min-h-11 text-sm hover:bg-surface-2';
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" aria-label="Conta" className="p-2 rounded-xl hover:bg-surface-2 min-h-11 min-w-11 grid place-items-center"><CircleUser className="w-5 h-5" /></button>
      {open && (
        <div role="menu" className="absolute right-0 top-12 z-50 w-72 max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-surface shadow-lg p-2">
          <p className="px-3 py-2 text-xs text-muted truncate">{ctx?.email}</p>
          <a role="menuitem" href={`${base}/aplicativo`} onClick={(e) => { onLink(e); setOpen(false); }} className={item}><Smartphone className="w-4 h-4" /> Meu aplicativo e notificações</a>
          {others.length > 0 && <>
            <p className="px-3 pt-2 text-xs text-muted">Trocar de condomínio</p>
            {others.map((o) => <a key={o.tenant_id} role="menuitem" href={`/c/${o.slug}`} onClick={(e) => { onLink(e); setOpen(false); }} className={item}><Building2 className="w-4 h-4" /> <span className="truncate">{o.name}</span></a>)}
          </>}
          {(ctx?.platform_admin || ctx?.platform_role) && <a role="menuitem" href="/admin" onClick={(e) => { onLink(e); setOpen(false); }} className={item}><Shield className="w-4 h-4" /> Administração da plataforma</a>}
          <button role="menuitem" className={`${item} text-danger`} onClick={async () => { await signOut(); navigate('/entrar', true); }}><LogOut className="w-4 h-4" /> Sair</button>
        </div>
      )}
    </div>
  );
}

export function TenantShell({ area, children }: { area: string; children: React.ReactNode }) {
  const t = useTenant();
  const { ctx } = useSession();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const base = `/c/${t.tenant.slug}`;
  const role = t.link.role;
  const admin = role === 'admin';
  const pending = usePendingAccess(t.tenant.id, t.can('approve'));
  const help = useScreenHelp(area, base);
  const items: NavItem[] = [
    // Agrupado por tarefa: operação do dia a dia, comunidade (pessoas e comunicação) e gestão.
    { area: 'painel', label: 'Visão geral', icon: LayoutDashboard, show: admin, group: 'Operação' },
    { area: 'central', label: 'Central da portaria', icon: ConciergeBell, show: t.isStaff && t.hasModule('concierge'), group: 'Operação' },
    { area: 'portaria', label: 'Encomendas', icon: PackageOpen, show: t.isStaff, match: ['portaria', 'totem-equipe'], group: 'Operação' },
    { area: 'visitantes', label: 'Visitantes', icon: DoorOpen, show: t.isStaff && t.hasModule('visitors'), group: 'Operação' },
    { area: 'cameras', label: 'Câmeras', icon: Video, show: t.isStaff && t.hasModule('cctv'), group: 'Operação' },
    { area: 'controle-acesso', label: 'Controle de acesso', icon: KeyRound, show: t.isStaff && t.hasModule('access_control'), group: 'Operação' },
    { area: 'interfonia', label: 'Interfonia', icon: Phone, show: t.isStaff && t.hasModule('intercom'), group: 'Operação' },
    { area: 'central-remota', label: 'Central remota', icon: Radio, show: t.isStaff && t.hasModule('remote_operations'), group: 'Operação' },
    { area: 'areas', label: 'Todas as áreas', icon: LayoutGrid, show: t.isStaff && hasOps(t), group: 'Operação' },
    { area: 'inteligencia', label: 'Inteligência', icon: Activity, show: admin && t.hasModule('analytics_ai'), group: 'Gestão' },
    { area: 'pessoas', label: 'Unidades e moradores', icon: UsersRound, show: t.can('approve') || admin, badge: pending, group: 'Comunidade' },
    { area: 'comunicados', label: 'Comunicados', icon: Megaphone, show: t.can('settings') || t.can('approve'), group: 'Comunidade' },
    { area: 'conversas', label: 'Conversas do WhatsApp', icon: MessageCircleMore, show: t.can('settings') && (DEMO || !!t.overview?.entitlements?.feature_whatsapp), group: 'Comunidade' },
    { area: 'relatorios', label: 'Relatórios', icon: ChartNoAxesCombined, show: admin, group: 'Gestão' },
    { area: 'entregadores', label: 'Entregadores', icon: Truck, show: admin, group: 'Gestão' },
    { area: 'auditoria-portaria', label: 'Auditoria da portaria', icon: ShieldCheck, show: t.can('team'), group: 'Gestão' },
  ];
  const bottom: NavItem[] = [
    { area: 'configuracoes', label: 'Configurações', icon: Settings2, show: t.can('settings') || t.can('billing') || t.can('team'), match: ['configuracoes', 'assinatura'] },
    { area: 'suporte', label: 'Suporte', icon: Headset, show: t.isStaff },
    { area: 'ajuda', label: 'Ajuda', icon: CircleHelp, show: true },
  ];
  const name = t.branding?.display_name || t.tenant.name;
  const logo = publicLogoUrl(t.branding?.logo_path);
  const state = t.overview?.commercial_state ?? t.link.commercial_state;

  // Drawer: foco no primeiro item; Escape fecha e devolve o foco ao botão.
  useEffect(() => {
    if (!open) return;
    drawer.current?.querySelector<HTMLElement>('a,button')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);
  const toggleCollapsed = () => setCollapsed((v) => { try { localStorage.setItem('pp_nav_collapsed', v ? '0' : '1'); } catch { /* ok */ } return !v; });

  const push = (area === 'painel' || area === 'portaria') && <PushPermissionNotice />;
  const notices = <>
    {/* Só bloqueio real aparece aqui; o prazo do teste fica em Plano e assinatura e no sino. */}
    {t.isStaff && state === 'restricted' && (
      <Alert tone="danger">Assinatura inativa: novos recebimentos estão bloqueados. Consulta, exportação e retirada de encomendas já guardadas continuam liberadas.{t.can('billing') && <> <a className="underline" href={`${base}/configuracoes?m=plano`} onClick={onLink}>Regularizar</a></>}</Alert>
    )}
    {t.isStaff && state === 'grace' && t.can('billing') && (
      <Alert tone="warning">O acesso pago terminou. Período de carência: regularize para não bloquear novos recebimentos. <a className="underline" href={`${base}/configuracoes?m=plano`} onClick={onLink}>Pagar assinatura</a></Alert>
    )}
    {t.isStaff && t.can('billing') && (area === 'painel' || area === 'configuracoes') && <ContractNotice tenantId={t.tenant.id} base={base} />}
  </>;

  if (admin) return (
    <AtlanticoShell area={area} base={base} name={name} subtitle="Administração" logo={logo} title={TITLES[area] || name}
      groups={GROUPS.map((title) => ({ title, items: items.filter((i) => i.show && i.group === title) })).filter((g) => g.items.length)} bottom={bottom.filter((i) => i.show)}
      open={open} onOpen={() => setOpen(true)} onClose={(refocus) => { setOpen(false); if (refocus) menuBtn.current?.focus(); }} collapsed={collapsed} onToggle={toggleCollapsed}
      menuBtn={menuBtn} drawer={drawer} help={help} push={push} notices={notices} actions={<><ShiftCountdown /><AppearanceButton /><NotificationBell /><AccountMenu base={base} /></>}>{children}</AtlanticoShell>
  );

  const entry = (i: NavItem): PrimeItem => ({ id: i.area, href: `${base}/${i.area}`, label: i.label, icon: i.icon, active: (i.match || [i.area]).includes(area), badge: i.badge,
    name: i.badge ? `${i.label} (${i.badge} pendente${i.badge > 1 ? 's' : ''})` : undefined });
  const groups = GROUPS.map((title) => ({ title, items: items.filter((i) => i.show && i.group === title).map(entry) })).filter((g) => g.items.length);
  const more = bottom.filter((i) => i.show).map(entry);
  const invites = <>{push}<TutorialOffer help={help} /></>;
  return (
    <PrimeShell profile="porteiro" area={area} name={name} logo={logo} branding={t.branding} groups={groups} bottom={more}
      // Celular: os quatro primeiros itens autorizados na barra; “Mais” abre o menu completo de sempre.
      tabs={[...groups.flatMap((g) => g.items).filter((i) => !MODULE_AREAS.includes(i.id)), ...more].slice(0, 4)}
      menu={{ open, onOpen: () => setOpen(true), onClose: (refocus) => { setOpen(false); if (refocus) menuBtn.current?.focus(); }, button: menuBtn, drawer }}
      collapsed={collapsed} onToggle={toggleCollapsed} person={{ name: ctx?.email || name, role: role === 'porteiro' ? 'Portaria' : 'Morador' }}
      context={<><ShiftCountdown /><p>{role === 'porteiro' ? 'Portaria' : 'Morador'} · <strong>{TITLES[area] || name}</strong></p></>}
      actions={<>
        {help.article && <a href={`${base}/ajuda?artigo=${help.article.slug}`} onClick={onLink} className="pr-action" aria-label="Ajuda desta tela" title="Ajuda desta tela"><HelpCircle aria-hidden /></a>}
        <AppearanceButton /><NotificationBell /><AccountMenu base={base} />
      </>} invites={area === 'portaria' && invites}>
      {t.hasModule('intercom') && <Incoming area={area} />}
      {notices}
      {area !== 'portaria' && invites}
      {children}
    </PrimeShell>
  );
}
