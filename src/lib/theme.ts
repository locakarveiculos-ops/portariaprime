/**
 * Tema do app (dentro do condomínio): cores da marca do condomínio + preferências de aparência de cada
 * pessoa neste aparelho (claro/escuro, paleta e tamanho do texto). Fora do condomínio (site, cadastro,
 * Admin) volta ao padrão Portaria Prime claro.
 */
import { supabaseUrl } from './supabase';
import { Appearance, Branding, paletteById, resolveMode, themeVars } from './theme-core';

export * from './theme-core';

/* Preferências pessoais (neste aparelho). */
const KEY = 'pp_appearance';
const DEFAULT: Appearance = { mode: 'condo', palette: 'condo', text: 'normal' };
let prefs: Appearance = load();
const listeners = new Set<() => void>();
function load(): Appearance {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!v || typeof v !== 'object') return { ...DEFAULT };
    return {
      mode: ['condo', 'light', 'dark', 'system'].includes(v.mode) ? v.mode : 'condo',
      palette: v.palette === 'condo' || paletteById(v.palette) ? v.palette : 'condo',
      text: v.text === 'large' ? 'large' : 'normal',
    };
  } catch { return { ...DEFAULT }; }
}
export const getAppearance = () => prefs;
export function setAppearance(p: Partial<Appearance>) {
  prefs = { ...prefs, ...p };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* aparelho sem armazenamento: vale só nesta sessão */ }
  render();
  listeners.forEach((l) => l());
}
export function subscribeAppearance(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }

let branding: Branding | null = null;
let media: MediaQueryList | null = null;

const MANAGED = ['--c-primary', '--c-primary-fg', '--c-secondary', '--c-accent', '--c-bg', '--c-surface', '--c-surface-2', '--c-border'];

function render() {
  const root = document.documentElement;
  for (const k of MANAGED) root.style.removeProperty(k);
  if (!branding) { root.dataset.theme = 'light'; root.dataset.text = 'normal'; return; }
  const mode = resolveMode(branding, prefs, !!media?.matches);
  root.dataset.theme = mode;
  root.dataset.text = prefs.text;
  for (const [k, val] of Object.entries(themeVars(branding, prefs, mode))) root.style.setProperty(k, val);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--c-surface').trim() || '#101F30');
}

export function applyTheme(b: Branding | null) {
  branding = b;
  if (!media && typeof matchMedia !== 'undefined') {
    media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener?.('change', () => render());
  }
  render();
}

export function publicLogoUrl(path: string | null | undefined) {
  if (!path) return null;
  return `${supabaseUrl}/storage/v1/object/public/tenant-public/${path}`;
}
