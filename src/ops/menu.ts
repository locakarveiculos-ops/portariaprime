/** Decide só o item de menu, sem carregar as telas. a = administração, p = portaria, m = morador. Conferido por teste contra o índice. */
import type { TenantState } from '../lib/tenant';
export const MENU: Record<string, string> = {
  portaria_plus: 'apm', notice_recovery: 'ap', parcel_inventory: 'ap', custody: 'ap', patrol: 'ap', unattended: 'ap', booking: 'apm', garage: 'apm', business: 'apm', lodging: 'apm', occupancy: 'am',
  cctv: 'ap', access_control: 'ap', intercom: 'apm', remote_operations: 'ap', documents: 'apm', maintenance: 'ap', condo_finance: 'am', assembly: 'am', community: 'apm', continuity: 'ap', privacy_desk: 'apm',
  integrations: 'a', biometrics: 'apm', setup_guide: 'ap', sites: 'ap', analytics_ai: 'a',
};
export const hasOps = (t: Pick<TenantState, 'hasModule' | 'link'>) => Object.entries(MENU).some(([m, r]) => r.includes(t.link.role[0]) && t.hasModule(m));
