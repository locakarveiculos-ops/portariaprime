import { PushPermissionNotice } from '../../components/PushToggle';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Incoming } from './operations/Incoming';
import { Building2, CircleUser, HelpCircle, LogOut, Shield, Smartphone } from 'lucide-react';
import { AppearanceButton } from '../../components/Appearance';
import { useSession } from '../../lib/session';
import { useRealtime, useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { supabase } from '../../lib/supabase';
import { navigate, onLink, useQuery } from '../../lib/router';
import { publicLogoUrl } from '../../lib/theme';
import { Alert } from '../../components/ui';
import { ContractNotice } from './ContractNotice';
import { NotificationBell } from '../../components/NotificationBell';
import { ShiftCountdown } from '../../components/ShiftCountdown';
import { useTour } from '../../components/TourGuide';
import { articleFor } from '../../lib/help';
import { loadProgress, saveProgress, toursFor } from '../../lib/tours';
import { AtlanticoShell } from './atlantico/AtlanticoShell';
import { InsightHost } from '../../components/insight/InsightHost';
import { PrimeShell } from '../prime/PrimeShell';
import { useNav, VISIT_SECTIONS, visitSection } from './nav';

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
  const { groups, tabs } = useNav(t, area, pending), section = visitSection(useQuery('aba'), t);
  const title = area === 'visitantes' && section !== 'agora' ? VISIT_SECTIONS[section].title : TITLES[area];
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

  const menu = { open, onOpen: () => setOpen(true), onClose: (refocus: boolean) => { setOpen(false); if (refocus) menuBtn.current?.focus(); }, button: menuBtn, drawer };
  const actions = <>
    {help.article && <a href={`${base}/ajuda?artigo=${help.article.slug}`} onClick={onLink} className={admin ? 'at-action' : 'pr-action'} aria-label="Ajuda desta tela" title="Ajuda desta tela"><HelpCircle aria-hidden /></a>}
    <AppearanceButton /><NotificationBell /><AccountMenu base={base} />
  </>;

  if (admin) return (
    <AtlanticoShell name={name} logo={logo} title={title || name} groups={groups} tabs={tabs} menu={menu} collapsed={collapsed} onToggle={toggleCollapsed}
      help={help} push={push} notices={notices} context={<><ShiftCountdown /><p>Painel do síndico</p></>} actions={actions}>{children}<InsightHost /></AtlanticoShell>
  );

  return (
    <PrimeShell profile="porteiro" area={area} name={name} logo={logo} branding={t.branding} groups={groups} tabs={tabs} menu={menu}
      collapsed={collapsed} onToggle={toggleCollapsed} person={{ name: ctx?.email || name, role: role === 'porteiro' ? 'Portaria' : 'Morador' }}
      tutorial={help.offer ? { accept: help.accept, dismiss: help.dismiss } : undefined}
      context={<><ShiftCountdown /><p>{role === 'porteiro' ? 'Portaria' : 'Morador'} · <strong>{title || name}</strong></p></>}
      actions={actions} invites={push}>
      {t.hasModule('intercom') && <Incoming area={area} />}
      {notices}
      {children}
    </PrimeShell>
  );
}
