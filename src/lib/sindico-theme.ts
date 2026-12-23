/** Tema do painel do síndico (Atlântico): escolha só deste navegador. Sem escolha, segue o padrão já resolvido para o condomínio. */
import { useSyncExternalStore } from 'react';

export type SindicoTheme = 'light' | 'dark';
const KEY = 'portaria-prime:sindico:theme:v1';
const listeners = new Set<() => void>();
let chosen: SindicoTheme | null = (() => {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch { return null; }
})();

export function setSindicoTheme(next: SindicoTheme) {
  chosen = next;
  try { localStorage.setItem(KEY, next); } catch { /* Armazenamento bloqueado: vale enquanto a página estiver aberta. */ }
  listeners.forEach((l) => l());
}
const current = (): SindicoTheme => chosen ?? (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
function subscribe(l: () => void) {
  listeners.add(l);
  // Só leitura: acompanha o tema geral enquanto não houver escolha própria (inclusive na prévia da marca).
  const o = new MutationObserver(l);
  o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => { listeners.delete(l); o.disconnect(); };
}
export const useSindicoTheme = () => useSyncExternalStore(subscribe, current);
