import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity, ArrowLeft, Bell, Building2, CalendarClock, ChartNoAxesColumn, ChevronRight, CircleHelp, ClipboardList, Coins, FileText, Headphones, Landmark,
  Layers, LayoutGrid, Menu, MessagesSquare, MonitorSmartphone, Moon, Package, PanelLeftClose, PanelLeftOpen, Scale, ScrollText, Settings,
  ShieldCheck, Sun, UserRound, Users, UsersRound, X,
} from 'lucide-react';
import { Alert } from '../../components/ui';
import { PortariaPrimeLogo, PortariaPrimeSymbol } from '../../components/Brand';
import type { PlatformSection } from '../../lib/platform-help';
import { AdminTheme, setAdminTheme, useAdminTheme } from './admin-theme';
import './super-admin.css';

type Item = readonly [PlatformSection, string];
const ICON: Record<PlatformSection, React.ElementType> = {
  overview: LayoutGrid, tenants: Building2, organizations: Landmark, users: Users, team: UsersRound, trials: CalendarClock, plans: Layers,
  quotes: FileText, costs: Coins, legal: Scale, orders: ClipboardList, devices: MonitorSmartphone, comodato: Package, notifications: Bell,
  contacts: MessagesSquare, support: Headphones, health: Activity, reports: ChartNoAxesColumn, audit: ScrollText, settings: Settings, help: CircleHelp,
};
// Só a organização visual. Quem decide o que aparece é a lista já autorizada que a página entrega.
const GROUPS: [string, PlatformSection[]][] = [
  ['', ['overview']],
  ['Gestão', ['tenants', 'organizations', 'users', 'team']],
  ['Comercial', ['trials', 'plans', 'quotes', 'costs', 'legal']],
  ['Operação', ['orders', 'devices', 'comodato']],
  ['Comunicação', ['notifications', 'contacts', 'support']],
  ['Sistema', ['health', 'reports', 'audit', 'settings', 'help']],
];
function grouped(items: readonly Item[]) {
  const known = new Set(GROUPS.flatMap(([, names]) => names));
  const groups = GROUPS.map(([title, names]) => ({ title, items: names.flatMap((n) => items.filter(([name]) => name === n)) }));
  return [...groups, { title: 'Outros', items: items.filter(([name]) => !known.has(name)) }].filter((g) => g.items.length);
}

type Mode = 'desktop' | 'medium' | 'mobile';
const QUERIES = ['(min-width: 1200px)', '(min-width: 900px)'];
const currentMode = (): Mode => matchMedia(QUERIES[0]).matches ? 'desktop' : matchMedia(QUERIES[1]).matches ? 'medium' : 'mobile';
function subscribeMode(l: () => void) {
  const lists = QUERIES.map((q) => matchMedia(q));
  lists.forEach((m) => m.addEventListener?.('change', l));
  return () => lists.forEach((m) => m.removeEventListener?.('change', l));
}

/** Raiz do escopo visual: os tokens de cor do Super Admin valem só daqui para dentro. */
export function SuperAdminRoot({ children, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className="pp-super-admin" data-theme={useAdminTheme()}>{children}</div>;
}

const THEMES: [AdminTheme, string, React.ElementType][] = [['light', 'Claro', Sun], ['dark', 'Escuro', Moon]];

export function SuperAdminShell({ items, section, onNavigate, role, tour, children }: {
  items: readonly Item[]; section: PlatformSection; onNavigate: (section: PlatformSection) => void; role: string; tour?: React.ReactNode; children: React.ReactNode;
}) {
  const theme = useAdminTheme();
  const mode = useSyncExternalStore(subscribeMode, currentMode);
  const [collapsed, setCollapsed] = useState(false); // computador: lateral recolhida
  const [open, setOpen] = useState(false); // telas menores: lateral sobreposta aberta
  const [tip, setTip] = useState<{ label: string; top: number; el: HTMLElement } | null>(null);
  const page = useRef<HTMLDivElement>(null), side = useRef<HTMLElement>(null), scrim = useRef<HTMLDivElement>(null);
  const mobile = mode === 'mobile', overlay = mode !== 'desktop' && open;
  const rail = mode === 'desktop' ? collapsed : mode === 'medium' && !open;
  const title = items.find(([name]) => name === section)?.[1];
  const close = useCallback(() => setOpen(false), []);

  // Mudar a largura só troca a forma da lateral; o conteúdo da página continua o mesmo.
  useEffect(() => { setOpen(false); setTip(null); side.current?.parentElement?.querySelectorAll('[data-tour].ring-accent').forEach((e) => e.classList.remove('ring-2', 'ring-accent')); }, [mode]);
  useEffect(() => { if (!rail) setTip(null); }, [rail]);
  useEffect(() => {
    if (!overlay) return;
    const opener = document.activeElement as HTMLElement | null, back = scrim.current;
    side.current?.querySelector<HTMLElement>('[data-side-toggle]')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const block = (e: Event) => e.preventDefault(); // a página atrás não rola com o menu aberto
    document.addEventListener('keydown', onKey);
    back?.addEventListener('wheel', block, { passive: false });
    back?.addEventListener('touchmove', block, { passive: false });
    return () => {
      document.removeEventListener('keydown', onKey);
      back?.removeEventListener('wheel', block); back?.removeEventListener('touchmove', block);
      const target = opener?.isConnected && opener !== document.body ? opener : page.current?.querySelector<HTMLElement>('.sa-menu');
      requestAnimationFrame(() => { if (!document.querySelector('[role="dialog"]')) target?.focus({ preventScroll: true }); });
    };
  }, [overlay, close]);

  const toggleLabel = mobile ? 'Fechar menu' : rail ? 'Expandir menu' : 'Recolher menu';
  const ToggleIcon = mobile ? X : rail ? PanelLeftOpen : PanelLeftClose;
  const middle = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  const showTip = (label: string) => (e: React.SyntheticEvent<HTMLElement>) => { if (rail) setTip({ label, el: e.currentTarget, top: middle(e.currentTarget) }); };
  const hideTip = () => setTip(null);

  return (
    <SuperAdminRoot data-mode={mode} data-rail={rail || undefined} data-open={overlay || undefined}>
      <div ref={scrim} className="sa-scrim" aria-hidden onMouseDown={close} />
      <aside ref={side} id="sa-side" className="sa-side" aria-label="Menu da administração global" inert={mobile && !open}
        role={mobile && open ? 'dialog' : undefined} aria-modal={mobile && open ? true : undefined}>
        <div className="sa-brand">
          <span className="sa-logo sa-on-dark"><PortariaPrimeLogo onDark className="h-11 w-auto" /></span>
          <span className="sa-logo sa-on-light"><PortariaPrimeLogo className="h-11 w-auto" /></span>
          <PortariaPrimeSymbol className="sa-symbol" />
          <button type="button" data-side-toggle className="sa-icon-btn" aria-label={toggleLabel} aria-expanded={!rail} aria-controls="sa-nav"
            onClick={() => (mode === 'desktop' ? setCollapsed((v) => !v) : setOpen((v) => !v))}
            onMouseEnter={showTip(toggleLabel)} onFocus={showTip(toggleLabel)} onMouseLeave={hideTip} onBlur={hideTip}><ToggleIcon aria-hidden /></button>
        </div>
        <nav id="sa-nav" data-tour={mobile ? undefined : 'platform-navigation'} aria-label="Áreas da administração global" className="sa-nav" onScroll={tip ? () => setTip((t) => t && { ...t, top: middle(t.el) }) : undefined}>
          {grouped(items).map((g) => (
            <div key={g.title} className="sa-group" role={g.title ? 'group' : undefined} aria-label={g.title || undefined}>
              {g.title && <p className="sa-group-title" aria-hidden><span>{g.title}</span></p>}
              {g.items.map(([name, label]) => {
                const Icon = ICON[name] || LayoutGrid;
                return (
                  <button key={name} type="button" className="sa-item" aria-current={section === name ? 'page' : undefined} onClick={() => { onNavigate(name); setOpen(false); window.scrollTo(0, 0); }}
                    onMouseEnter={showTip(label)} onFocus={showTip(label)} onMouseLeave={hideTip} onBlur={hideTip}>
                    <Icon aria-hidden /><span className="sa-item-label">{label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        {tip && <span className="sa-tip" aria-hidden style={{ top: tip.top }}>{tip.label}</span>}
      </aside>

      <div ref={page} className="sa-page" inert={overlay}>
        <header className="sa-header">
          <div className="sa-bar">
            <button type="button" className="sa-icon-btn sa-menu" data-tour={mobile ? 'platform-navigation' : undefined} aria-label="Abrir menu" aria-expanded={open} aria-controls="sa-side" onClick={() => setOpen(true)}><Menu aria-hidden /></button>
            <div className="sa-crumbs"><ShieldCheck aria-hidden /><h1>Administração global</h1><ChevronRight aria-hidden className="sa-crumb-sep" /><span className="sa-crumb">{title}</span></div>
            <button type="button" className="sa-icon-btn sa-theme-one" aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'} onClick={() => setAdminTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />}</button>
            <p className="sa-role"><span className="sa-avatar" aria-hidden><UserRound /></span><span className="sr-only">Papel global: </span><span>{role}</span></p>
          </div>
          <div className="sa-theme" role="group" aria-label="Tema da administração global">
            {THEMES.map(([id, label, Icon]) => <button key={id} type="button" aria-pressed={theme === id} onClick={() => setAdminTheme(id)}><Icon aria-hidden />{label}</button>)}
          </div>
          <a href="/app" className="sa-back"><ArrowLeft aria-hidden />Voltar aos condomínios</a>
        </header>
        <main className="sa-content">
          <div className="sa-title"><h2>{title}</h2>{tour}</div>
          <div className="sa-notice"><Alert>Somente metadados autorizados. Acesso global não permite consultar fotos, assinaturas ou conteúdo de encomendas dos clientes.</Alert></div>
          {children}
        </main>
      </div>
    </SuperAdminRoot>
  );
}
