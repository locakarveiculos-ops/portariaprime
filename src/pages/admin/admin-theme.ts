/** Tema visual do Super Admin: só neste navegador, só nesta área. Não usa nem altera a aparência geral do app. */
import { useSyncExternalStore } from 'react';

export type AdminTheme = 'dark' | 'light';
const KEY = 'portaria-prime:super-admin:theme:v1';
const listeners = new Set<() => void>();
const read = (): AdminTheme => { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } };
let theme = read();

export function setAdminTheme(next: AdminTheme) {
  theme = next;
  try { localStorage.setItem(KEY, next); } catch { /* Armazenamento bloqueado: a escolha vale enquanto a página estiver aberta. */ }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAdminTheme = () => useSyncExternalStore(subscribe, () => theme);
