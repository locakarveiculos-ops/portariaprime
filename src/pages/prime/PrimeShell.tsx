import React, { useEffect, useMemo, useState } from 'react';
import { Building2, ChevronDown, ChevronsLeft, ChevronsRight, CirclePlay, Menu, X } from 'lucide-react';
import { useAppearance } from '../../components/Appearance';
import { PortariaPrimeLogo, PortariaPrimeSymbol } from '../../components/Brand';
import { PortalHost } from '../../components/portal-host';
import { onLink } from '../../lib/router';
import type { Branding } from '../../lib/theme';
import { PrimeContext, PrimeProfile } from './context';
import '../../components/desk.css';
import './fontes.css';
import './prime.css';

export interface PrimeItem { id: string; href: string; label: string; icon: React.ElementType; active: boolean; badge?: number; name?: string }
/** `onToggle`: menu extenso, o título do grupo abre e fecha. Sem ele, o grupo fica sempre aberto. */
export interface PrimeGroup { id?: string; title: string; items: PrimeItem[]; open?: boolean; onToggle?: () => void }
export interface PrimeMenu { open: boolean; onOpen: () => void; onClose: (refocus: boolean) => void; button: React.RefObject<HTMLButtonElement | null>; drawer: React.RefObject<HTMLElement | null> }

/** Cores padrão do cadastro (as mesmas de Configurações › Marca): iguais a elas, o condomínio não personalizou nada. */
const STANDARD = { color_primary: '#101F30', color_secondary: '#126B61', color_accent: '#C8AB78' } as const;
const custom = (b: Branding | null | undefined) => (Object.keys(STANDARD) as (keyof typeof STANDARD)[])
  .filter((k) => b?.[k] && b[k]!.toUpperCase() !== STANDARD[k]).map((k) => k.slice(6));

/** Moldura visual da portaria e do morador. Itens, permissões, avisos e estado chegam prontos de cada perfil. */
export function PrimeShell({ profile, area, name, logo, branding, context, groups, bottom = [], tabs, menu, person, collapsed, onToggle, actions, invites, tutorial, overlay, children }: {
  profile: PrimeProfile; area: string; name: string; logo: string | null; branding: Branding | null | undefined; context: React.ReactNode;
  groups: PrimeGroup[]; bottom?: PrimeItem[]; tabs: PrimeItem[]; menu?: PrimeMenu; person: { name: string; role: string };
  collapsed: boolean; onToggle: () => void; actions: React.ReactNode; invites?: React.ReactNode; tutorial?: { accept: () => void; dismiss: () => void }; overlay?: React.ReactNode; children: React.ReactNode;
}) {
  const palette = useAppearance().palette !== 'condo';
  const [host, setHost] = useState<HTMLElement | null>(null);
  const shell = useMemo(() => ({ profile, invites }), [profile, invites]);
  const open = !!menu?.open, button = menu?.button;
  // Ao fechar o menu, a página atrás só volta a aceitar foco depois de redesenhada: devolve ao botão nesse momento.
  useEffect(() => {
    if (!open) return;
    return () => { requestAnimationFrame(() => { if (document.activeElement === document.body) button?.current?.focus({ preventScroll: true }); }); };
  }, [open, button]);

  const badge = (n?: number, testId?: string) => !!n && <span aria-hidden data-testid={testId} className="pr-badge">{n > 99 ? '99+' : n}</span>;
  const link = (i: PrimeItem, cls: string) => (
    <a key={i.id} href={i.href} onClick={(e) => { onLink(e); menu?.onClose(false); }} aria-current={i.active ? 'page' : undefined} aria-label={i.name} title={cls === 'pr-item' ? i.label : undefined} className={cls}>
      <span className="pr-icon"><i.icon strokeWidth={1.8} aria-hidden />{cls === 'pr-tab' && badge(i.badge)}</span><span className="pr-label">{i.label}</span>{cls !== 'pr-tab' && badge(i.badge, `badge-${i.id}`)}
    </a>
  );
  const nav = (
    <div className="pr-scroll">
      <nav aria-label="Principal">
        {groups.map((g) => (
          <div key={g.id || g.title} className="pr-group" role="group" aria-label={g.title || undefined} data-closed={g.open === false || undefined}>
            {g.onToggle ? <button type="button" className="pr-group-title" aria-expanded={g.open !== false} onClick={g.onToggle}>{g.title}<ChevronDown aria-hidden /></button> : g.title && <p className="pr-group-title" aria-hidden>{g.title}</p>}
            {g.items.map((i) => link(i, 'pr-item'))}
          </div>
        ))}
      </nav>
      {bottom.length > 0 && <div className="pr-group pr-bottom">{bottom.map((i) => link(i, 'pr-item'))}</div>}
    </div>
  );
  // Fora da área que rola: não cobre nenhum item do menu.
  const guide = tutorial && (
    <div className="pr-tutorial"><p><CirclePlay aria-hidden /><span>Primeira vez aqui?</span></p>
      <button type="button" onClick={() => { menu?.onClose(false); tutorial.accept(); }}>Fazer o tutorial</button>
      <button type="button" className="pr-later" onClick={tutorial.dismiss}>Agora não</button></div>
  );
  const crest = (alt = '') => logo ? <img src={logo} alt={alt} className="pr-crest" /> : <span className="pr-crest"><Building2 aria-hidden /></span>;
  const who = <div className="pr-person" title={person.name}><span className="pr-avatar" aria-hidden>{person.name.trim().split(/[\s.@_-]+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase()}</span><div><p>{person.name}</p><p>{person.role}</p></div></div>;

  return (
    <PrimeContext.Provider value={shell}>
      <PortalHost.Provider value={host}>
        <div className="pp-prime" data-profile={profile} data-mini={collapsed || undefined} data-brand={palette ? 'palette' : custom(branding).join(' ') || undefined}>
          <aside className="pr-side" aria-label="Menu lateral">
            <div className="pr-brand"><PortariaPrimeLogo className="pr-logo" /><PortariaPrimeLogo onDark className="pr-logo pr-logo-dark" /><PortariaPrimeSymbol className="pr-symbol" /></div>
            {nav}{guide}
            <button type="button" onClick={onToggle} className="pr-toggle" aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}>{collapsed ? <ChevronsRight aria-hidden /> : <><ChevronsLeft aria-hidden /><span aria-hidden>Recolher</span></>}</button>
            {who}
          </aside>
          {menu && open && (
            <div className="pr-drawer" role="dialog" aria-modal="true" aria-label="Menu">
              <div className="pr-scrim" onClick={() => menu.onClose(true)} />
              <aside ref={menu.drawer} className="pr-side">
                <div className="pr-brand">{crest()}<p className="pr-name">{name}</p><button type="button" onClick={() => menu.onClose(true)} className="pr-close" aria-label="Fechar menu"><X aria-hidden /></button></div>
                {nav}{guide}{who}
              </aside>
            </div>
          )}
          <div className="pr-page" inert={open ? true : undefined}>
            <header className="pr-top">
              {crest()}
              <div className="pr-id"><p className="pr-name" title={name}>{name}</p><div className="pr-context">{context}</div></div>
              <div className="pr-actions">{actions}</div>
            </header>
            {overlay}
            <main className="pr-main" data-area={area}>{children}</main>
            <nav aria-label={menu ? 'Atalhos' : 'Principal'} className="pr-tabs">
              {tabs.map((i) => link(i, 'pr-tab'))}
              {menu && <button ref={menu.button} type="button" onClick={menu.onOpen} aria-label="Mais: abrir menu" className="pr-tab"><span className="pr-icon"><Menu strokeWidth={1.8} aria-hidden /></span><span className="pr-label">Mais</span></button>}
            </nav>
          </div>
          <div ref={setHost} className="pr-portals" />
        </div>
      </PortalHost.Provider>
    </PrimeContext.Provider>
  );
}
