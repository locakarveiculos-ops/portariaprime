import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Building2, CirclePlay, HelpCircle, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useAppearance } from '../../../components/Appearance';
import { PortariaPrimeLogo, PortariaPrimeSymbol } from '../../../components/Brand';
import { PortalHost } from '../../../components/portal-host';
import { onLink } from '../../../lib/router';
import { useSindicoTheme } from '../../../lib/sindico-theme';
import { themeVars } from '../../../lib/theme';
import type { NavItem, ScreenHelpState } from '../TenantShell';
import { SindicoContext } from './context';
import './atlantico.css';

/** Moldura visual do painel do síndico. Itens, permissões, avisos e estado vêm prontos do TenantShell. */
export function AtlanticoShell({ area, base, name, subtitle, logo, title, groups, bottom, open, onOpen, onClose, collapsed, onToggle, menuBtn, drawer, help, push, notices, actions, children }: {
  area: string; base: string; name: string; subtitle: string; logo: string | null; title: string; groups: { title: string; items: NavItem[] }[]; bottom: NavItem[];
  open: boolean; onOpen: () => void; onClose: (refocus: boolean) => void; collapsed: boolean; onToggle: () => void;
  menuBtn: React.RefObject<HTMLButtonElement | null>; drawer: React.RefObject<HTMLElement | null>;
  help: ScreenHelpState; push: React.ReactNode; notices: React.ReactNode; actions: React.ReactNode; children: React.ReactNode;
}) {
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

  const link = (i: NavItem, mini: boolean) => {
    const active = (i.match || [i.area]).includes(area);
    return (
      <a key={i.area} href={`${base}/${i.area}`} onClick={(e) => { onLink(e); onClose(false); }} aria-current={active ? 'page' : undefined} className="at-item"
        title={mini ? i.label : undefined} aria-label={mini || i.badge ? `${i.label}${i.badge ? ` (${i.badge} pendente${i.badge > 1 ? 's' : ''})` : ''}` : undefined}>
        <i.icon strokeWidth={1.75} aria-hidden />{!mini && <span className="at-item-label">{i.label}</span>}
        {!!i.badge && <span aria-hidden data-testid={`badge-${i.area}`} className="at-badge">{i.badge > 99 ? '99+' : i.badge}</span>}
      </a>
    );
  };
  const nav = (mini: boolean, toggle: React.ReactNode) => <>
    <div className="at-brand" title={mini ? name : undefined}>
      {logo ? <img src={logo} alt={mini ? name : ''} className="at-logo" /> : <span className="at-logo at-logo-empty" aria-label={mini ? name : undefined}><Building2 aria-hidden /></span>}
      {!mini && <div className="at-brand-text"><p className="at-name">{name}</p><p className="at-sub">{subtitle}</p></div>}
      {toggle}
    </div>
    <div className="at-scroll">
      <nav aria-label="Principal">
        {groups.map((g) => <div key={g.title} className="at-group" role="group" aria-label={g.title}>{!mini && <p className="at-group-title" aria-hidden>{g.title}</p>}{g.items.map((i) => link(i, mini))}</div>)}
      </nav>
      <div className="at-group at-bottom">{bottom.map((i) => link(i, mini))}</div>
      <div className="at-waves" aria-hidden />
      {help.offer && (mini
        ? <button type="button" className="at-item at-tutorial-mini" title="Fazer o tutorial" aria-label="Fazer o tutorial" onClick={help.accept}><CirclePlay aria-hidden /></button>
        : <div className="at-tutorial"><p><CirclePlay aria-hidden />Primeira vez aqui?</p>
          <button type="button" onClick={() => { onClose(false); help.accept(); }}>Fazer o tutorial<ArrowRight aria-hidden /></button>
          <button type="button" className="at-later" onClick={help.dismiss}>Agora não</button></div>)}
      <div className="at-tech">{mini ? <PortariaPrimeSymbol className="at-symbol" /> : <><p>Tecnologia</p><PortariaPrimeLogo onDark className="at-prime" /></>}</div>
    </div>
  </>;

  return (
    <SindicoContext.Provider value={context}>
      <PortalHost.Provider value={host}>
        <div className="pp-sindico" data-theme={theme} data-mini={collapsed || undefined} style={style}>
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
              <div className="at-bar">
                <button ref={menuBtn} type="button" onClick={onOpen} aria-label="Abrir menu" className="at-menu"><Menu aria-hidden /></button>
                <div className="at-id">{logo ? <img src={logo} alt="" className="at-logo" /> : <span className="at-logo at-logo-empty"><Building2 aria-hidden /></span>}<p className="at-name">{name}</p></div>
                <div className="at-actions">{actions}</div>
              </div>
              <div className="at-head"><p className="at-eyebrow">Painel do síndico</p><div ref={setHead} className="at-slot" /><p className="at-fallback">{title}</p></div>
              {help.article && <a href={`${base}/ajuda?artigo=${help.article.slug}`} onClick={onLink} className="at-help" aria-label="Ajuda desta tela"><HelpCircle aria-hidden />Ajuda desta tela</a>}
            </header>
            <main className="at-main">
              {notices}
              <div ref={home} className="at-push-home" />
              {push && createPortal(push, node)}
              {children}
            </main>
          </div>
          <div ref={setHost} className="at-portals" />
        </div>
      </PortalHost.Provider>
    </SindicoContext.Provider>
  );
}
