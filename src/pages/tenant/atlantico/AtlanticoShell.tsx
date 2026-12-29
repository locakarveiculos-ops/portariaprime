import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, ChevronDown, CirclePlay, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useAppearance } from '../../../components/Appearance';
import { PortariaPrimeLogo, PortariaPrimeSymbol } from '../../../components/Brand';
import { PortalHost } from '../../../components/portal-host';
import { onLink } from '../../../lib/router';
import { useSindicoTheme } from '../../../lib/sindico-theme';
import { themeVars } from '../../../lib/theme';
import type { PrimeMenu } from '../../prime/PrimeShell';
import type { NavGroup, NavItem } from '../nav';
import type { ScreenHelpState } from '../TenantShell';
import { SindicoContext } from './context';
import '../../../components/desk.css';
import '../../prime/fontes.css';
import './atlantico.css';

/** Moldura visual do painel do síndico. Itens, permissões, avisos e estado vêm prontos do TenantShell. */
export function AtlanticoShell({ name, logo, title, groups, tabs, menu, collapsed, onToggle, help, push, notices, context: place, actions, children }: {
  name: string; logo: string | null; title: string; groups: NavGroup[]; tabs: NavItem[]; menu: PrimeMenu; collapsed: boolean; onToggle: () => void;
  help: ScreenHelpState; push: React.ReactNode; notices: React.ReactNode; context: React.ReactNode; actions: React.ReactNode; children: React.ReactNode;
}) {
  const { open, onOpen, onClose, button: menuBtn, drawer } = menu;
  const theme = useSindicoTheme();
  const appearance = useAppearance();
  const [head, setHead] = useState<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const home = useRef<HTMLDivElement>(null);
  const [node] = useState(() => { const d = document.createElement('div'); d.className = 'at-push'; return d; });
  useLayoutEffect(() => { if (!node.parentNode) home.current?.append(node); }, [node]);
  // Ao fechar o menu móvel, a página atrás só volta a aceitar foco depois de redesenhada: devolve ao botão nesse momento.
  useEffect(() => {
    if (!open) return;
    return () => { requestAnimationFrame(() => { if (document.activeElement === document.body) menuBtn.current?.focus({ preventScroll: true }); }); };
  }, [open, menuBtn]);
  const slot = useMemo(() => ({ node, home }), [node]);
  const context = useMemo(() => ({ theme, head, push: slot }), [theme, head, slot]);
  // Paleta escolhida pela pessoa em Aparência continua valendo nas ações; sem escolha, as cores do Atlântico.
  const style = useMemo(() => {
    if (appearance.palette === 'condo') return undefined;
    const v = themeVars(null, appearance, theme);
    return Object.fromEntries(['--c-primary', '--c-primary-fg', '--c-secondary', '--c-accent'].filter((k) => v[k]).map((k) => [k, v[k]])) as React.CSSProperties;
  }, [appearance, theme]);

  const link = (i: NavItem, mini: boolean) => (
    <a key={i.id} href={i.href} onClick={(e) => { onLink(e); onClose(false); }} aria-current={i.active ? 'page' : undefined} className="at-item" title={mini ? i.label : undefined} aria-label={i.name || (mini ? i.label : undefined)}>
      <i.icon strokeWidth={1.75} aria-hidden />{!mini && <span className="at-item-label">{i.label}</span>}
      {!!i.badge && <span aria-hidden data-testid={`badge-${i.id}`} className="at-badge">{i.badge > 99 ? '99+' : i.badge}</span>}
    </a>
  );
  const nav = (mini: boolean, toggle: React.ReactNode) => <>
    <div className="at-brand">{mini ? <PortariaPrimeSymbol className="at-symbol" /> : <PortariaPrimeLogo onDark className="at-prime" />}{toggle}</div>
    <div className="at-scroll">
      <nav aria-label="Principal">
        {groups.map((g) => (
          <div key={g.id} className="at-group" role="group" aria-label={g.title || undefined} data-closed={(!g.open && !mini) || undefined}>
            {!mini && (g.onToggle ? <button type="button" className="at-group-title" aria-expanded={g.open} onClick={g.onToggle}>{g.title}<ChevronDown aria-hidden /></button> : g.title && <p className="at-group-title" aria-hidden>{g.title}</p>)}
            {g.items.map((i) => link(i, mini))}
          </div>
        ))}
      </nav>
      <div className="at-waves" aria-hidden />
    </div>
    {/* Fora da área que rola: não cobre nenhum item do menu. */}
    {help.offer && (mini
      ? <button type="button" className="at-item at-tutorial-mini" title="Fazer o tutorial" aria-label="Fazer o tutorial" onClick={help.accept}><CirclePlay aria-hidden /></button>
      : <div className="at-tutorial"><p><CirclePlay aria-hidden />Primeira vez aqui?</p>
        <button type="button" onClick={() => { onClose(false); help.accept(); }}>Fazer o tutorial</button>
        <button type="button" className="at-later" onClick={help.dismiss}>Agora não</button></div>)}
  </>;

  return (
    <SindicoContext.Provider value={context}>
      <PortalHost.Provider value={host}>
        <div className="pp-sindico" data-theme={theme} data-mini={collapsed || undefined} data-brand={appearance.palette !== 'condo' ? 'palette' : undefined} style={style}>
          <aside className="at-side" aria-label="Menu do painel">
            {nav(collapsed, <button type="button" onClick={onToggle} className="at-side-btn" aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}>{collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}</button>)}
          </aside>
          {open && (
            <div className="at-drawer" role="dialog" aria-modal="true" aria-label="Menu">
              <div className="at-scrim" onClick={() => onClose(true)} />
              <aside ref={drawer} className="at-side">
                {nav(false, <button type="button" onClick={() => onClose(true)} className="at-side-btn" aria-label="Fechar menu"><X aria-hidden /></button>)}
              </aside>
            </div>
          )}
          <div className="at-page" inert={open ? true : undefined}>
            <header className="at-top">
              {logo ? <img src={logo} alt="" className="at-logo" /> : <span className="at-logo at-logo-empty"><Building2 aria-hidden /></span>}
              <div className="at-id"><p className="at-name" title={name}>{name}</p><div className="at-context">{place}</div></div>
              <div className="at-actions">{actions}</div>
            </header>
            <main className="at-main">
              <div className="at-head"><div ref={setHead} className="at-slot" /><p className="at-fallback">{title}</p></div>
              {notices}
              <div ref={home} className="at-push-home" />
              {push && createPortal(push, node)}
              {children}
            </main>
            <nav aria-label="Atalhos" className="at-tabs">
              {tabs.map((i) => <a key={i.id} href={i.href} onClick={onLink} aria-current={i.active ? 'page' : undefined} aria-label={i.name} className="at-tab"><span className="at-tab-icon"><i.icon strokeWidth={1.8} aria-hidden />{!!i.badge && <span aria-hidden className="at-badge">{i.badge > 99 ? '99+' : i.badge}</span>}</span>{i.label}</a>)}
              <button ref={menuBtn} type="button" onClick={onOpen} aria-label="Mais: abrir menu" className="at-tab"><span className="at-tab-icon"><Menu strokeWidth={1.8} aria-hidden /></span>Mais</button>
            </nav>
          </div>
          <div ref={setHost} className="at-portals" />
        </div>
      </PortalHost.Provider>
    </SindicoContext.Provider>
  );
}
