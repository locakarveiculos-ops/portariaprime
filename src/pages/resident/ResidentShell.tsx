import { PushPermissionNotice } from '../../components/PushToggle';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Incoming } from '../tenant/operations/Incoming';
import { Phone, Bell, CircleHelp, ClipboardList, DoorOpen, House, LayoutGrid, UserRound } from 'lucide-react';
import { hasOps } from '../../ops/menu';
import { AppearanceButton } from '../../components/Appearance';
import { rpc } from '../../lib/api';
import { useTenant } from '../../lib/tenant';
import { onLink } from '../../lib/router';
import { publicLogoUrl } from '../../lib/theme';
import { unitName } from '../../lib/format';
import { useNotifications } from '../../components/NotificationBell';
import { useSession } from '../../lib/session';
import { AnnouncementPopup } from './AnnouncementPopup';
import { Alert, Button, Spinner } from '../../components/ui';
import { PrimeItem, PrimeShell } from '../prime/PrimeShell';

export interface Unit { id: string; block: string | null; label: string; since?: string }
interface ResidentState {
  base: string; name: string | null; email: string; units: Unit[];
  unit: string | null; setUnit: (id: string | null) => void;
  unread: number; refreshUnread: () => Promise<void>; reloadProfile: () => Promise<void>;
}
const Ctx = createContext<ResidentState>(null!);
export const useResident = () => useContext(Ctx);

/** Área do morador → item da navegação ativo. */
// Detalhe da encomenda é aberto de vários lugares: nenhum destino fica marcado por engano.
const ACTIVE: Record<string, string> = { areas: 'areas', interfonia: 'interfonia', inicio: 'inicio', historico: 'historico', comprovante: 'historico', notificacoes: 'notificacoes', conta: 'conta', ajuda: 'conta', visitantes: 'visitantes' };
/** Artigo de ajuda contextual por área. */
export const HELP_FOR: Record<string, string> = { inicio: 'morador-chegou', encomenda: 'morador-retirar', historico: 'morador-comprovante', notificacoes: 'morador-notificacoes', conta: 'morador-notificacoes', visitantes: 'morador-visitantes' };

export function ResidentShell({ area, children }: { area: string; children: React.ReactNode }) {
  const t = useTenant();
  const base = `/c/${t.tenant.slug}`;
  const [profile, setProfile] = useState<{ full_name: string | null; email: string; units: Unit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefKey = `pp_unit:${t.tenant.id}`;
  const [unit, setUnitState] = useState<string | null>(() => { try { return sessionStorage.getItem(prefKey); } catch { return null; } });
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('pp_res_nav') === '1'; } catch { return false; } });
  const { session } = useSession();
  const { data, load: refreshUnread } = useNotifications(false);
  const unread = data?.unread || 0;

  const reloadProfile = useCallback(async () => {
    setError(null);
    try { setProfile(await rpc('resident_profile', { p_tenant: t.tenant.id })); } catch (e: any) { setError(e.message); }
  }, [t.tenant.id]);
  useEffect(() => { void reloadProfile(); }, [reloadProfile]);

  const units = profile?.units || [];
  // Unidade escolhida que deixou de ser do usuário volta para "todas".
  const current = unit && units.some((u) => u.id === unit) ? unit : null;
  const setUnit = (id: string | null) => { setUnitState(id); try { id ? sessionStorage.setItem(prefKey, id) : sessionStorage.removeItem(prefKey); } catch { /* ok */ } };
  const toggle = () => setCollapsed((v) => { try { localStorage.setItem('pp_res_nav', v ? '0' : '1'); } catch { /* ok */ } return !v; });

  const name = t.branding?.display_name || t.tenant.name;
  const logo = publicLogoUrl(t.branding?.logo_path);
  const active = ACTIVE[area] || '';
  const label = (l: string, n?: number) => (n ? `${l}, ${n} não lidas` : l);
  const items: PrimeItem[] = ([
    ['inicio', 'Início', House], ['historico', 'Histórico', ClipboardList],
    ...(t.hasModule('visitors') ? [['visitantes', 'Visitas', DoorOpen]] : []),
    ...(t.hasModule('intercom') ? [['interfonia', 'Interfone', Phone]] : []),
    ...(hasOps(t) ? [['areas', 'Serviços', LayoutGrid]] : []),
    ['notificacoes', 'Notificações', Bell, unread], ['conta', 'Minha conta', UserRound],
  ] as [string, string, React.ElementType, number?][]).map(([id, l, icon, n]) => ({ id, href: `${base}/${id}`, label: l, icon, active: active === id, badge: n, name: label(l, n) }));

  return (
    <PrimeShell profile="morador" area={area} name={name} logo={logo} branding={t.branding} groups={[{ title: 'Meu espaço', items }]}
      // Com Serviços ligado, o interfone sai da barra do celular (cabem seis) e fica no menu e em Serviços.
      tabs={hasOps(t) ? items.filter((i) => i.id !== 'interfonia') : items}
      collapsed={collapsed} onToggle={toggle} person={{ name: profile?.full_name || profile?.email || session?.user.email || 'Morador', role: 'Morador' }}
      overlay={session?.user.id && <AnnouncementPopup key={`${t.tenant.id}:${session.user.id}`} userId={session.user.id} onRead={refreshUnread} />}
      context={<>
        {units.length === 1 && <p>{unitName(units[0].block, units[0].label, t.unitLabels)}</p>}
        {units.length > 1 && (
          <select aria-label="Unidade" value={current || ''} onChange={(e) => setUnit(e.target.value || null)}>
            <option value="">Todas as minhas unidades</option>
            {units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}</option>)}
          </select>
        )}
      </>}
      actions={<>
        <a href={`${base}/ajuda${HELP_FOR[area] ? `?artigo=${HELP_FOR[area]}` : ''}`} onClick={onLink} aria-label="Ajuda desta tela" title="Ajuda" className="pr-action"><CircleHelp aria-hidden /></a>
        <AppearanceButton />
        <a href={`${base}/notificacoes`} onClick={onLink} aria-label={label('Notificações', unread)} className="pr-action"><Bell aria-hidden />{unread > 0 && <span aria-hidden className="pr-badge">{unread > 99 ? '99+' : unread}</span>}</a>
      </>}>
      {t.hasModule('intercom') && <Incoming area={area} />}
      {area === 'inicio' && <PushPermissionNotice />}
      {error ? <div className="space-y-3"><Alert tone="danger">Não foi possível carregar seus dados agora. {error}</Alert><Button onClick={reloadProfile}>Tentar novamente</Button></div>
        : !profile ? <Spinner />
        : <Ctx.Provider value={{ base, name: profile.full_name, email: profile.email, units, unit: current, setUnit, unread, refreshUnread, reloadProfile }}>{children}</Ctx.Provider>}
    </PrimeShell>
  );
}
