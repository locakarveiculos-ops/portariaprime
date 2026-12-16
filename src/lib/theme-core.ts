// Regras puras do tema (sem DOM nem Supabase): paletas, contraste e variáveis CSS. Testável no Node.
export interface Branding {
  display_name?: string | null;
  logo_path?: string | null;
  color_primary?: string | null;
  color_secondary?: string | null;
  color_accent?: string | null;
  theme?: 'light' | 'dark' | 'system';
  app_icons_version?: number | null;
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

function luminance(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** Razão de contraste WCAG entre duas cores. */
export function contrast(a: string, b: string) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Texto legível sobre a cor (branco ou tinta). */
export function onColor(hex: string) {
  return contrast(hex, '#FFFFFF') >= contrast(hex, '#18283A') ? '#FFFFFF' : '#18283A';
}

/* --------------------------------------------------------------------------------------------- */
/* Paletas prontas (premium). Claro: marca + secundária + destaque. Escuro: superfícies próprias.  */
/* Contraste conferido em tests/theme.test.mjs (texto ≥ 4,5:1 sobre as superfícies).              */
/* --------------------------------------------------------------------------------------------- */
export interface Palette {
  id: string; name: string;
  light: { primary: string; secondary: string; accent: string; bg: string; surface2: string; border: string };
  dark: { primary: string; secondary: string; accent: string; bg: string; surface: string; surface2: string; border: string };
}
export const PALETTES: Palette[] = [
  { id: 'prime', name: 'Prime (meia-noite e champagne)',
    light: { primary: '#101F30', secondary: '#126B61', accent: '#C8AB78', bg: '#F7F5F0', surface2: '#EFECE4', border: '#DED9CE' },
    dark: { primary: '#E9E4D8', secondary: '#4FC3B2', accent: '#C8AB78', bg: '#0B1622', surface: '#101F30', surface2: '#17293D', border: '#24384F' } },
  { id: 'oceano', name: 'Oceano',
    light: { primary: '#0B3D5C', secondary: '#0E7490', accent: '#38BDF8', bg: '#F3F7FA', surface2: '#E6EEF4', border: '#D3DEE7' },
    dark: { primary: '#BAE6FD', secondary: '#38BDF8', accent: '#38BDF8', bg: '#06141D', surface: '#0B2130', surface2: '#112E42', border: '#1D4058' } },
  { id: 'esmeralda', name: 'Esmeralda',
    light: { primary: '#0F3D32', secondary: '#15803D', accent: '#D4AF37', bg: '#F4F7F4', surface2: '#E6EEE8', border: '#D2DED5' },
    dark: { primary: '#BBF7D0', secondary: '#4ADE80', accent: '#D4AF37', bg: '#06130E', surface: '#0C2019', surface2: '#132E24', border: '#1F4235' } },
  { id: 'grafite', name: 'Grafite',
    light: { primary: '#1F2937', secondary: '#374151', accent: '#F59E0B', bg: '#F6F6F7', surface2: '#ECEDEF', border: '#DCDEE2' },
    dark: { primary: '#E5E7EB', secondary: '#9CA3AF', accent: '#F59E0B', bg: '#0C0E12', surface: '#15181E', surface2: '#1E222A', border: '#2D323C' } },
  { id: 'vinho', name: 'Vinho',
    light: { primary: '#4A1525', secondary: '#9F1239', accent: '#E8B4A0', bg: '#F9F5F4', surface2: '#F1E8E7', border: '#E3D5D3' },
    dark: { primary: '#FBCFE8', secondary: '#FB7185', accent: '#E8B4A0', bg: '#16080C', surface: '#231016', surface2: '#311820', border: '#46242F' } },
  { id: 'ametista', name: 'Ametista',
    light: { primary: '#2E1A47', secondary: '#6D28D9', accent: '#C4B5FD', bg: '#F7F5FA', surface2: '#EDE9F4', border: '#DDD6E8' },
    dark: { primary: '#DDD6FE', secondary: '#A78BFA', accent: '#C4B5FD', bg: '#100A19', surface: '#1A1228', surface2: '#241A37', border: '#36294E' } },
];
export const paletteById = (id?: string | null) => PALETTES.find((p) => p.id === id) || null;

export type ModePref = 'condo' | 'light' | 'dark' | 'system';
export interface Appearance { mode: ModePref; palette: 'condo' | string; text: 'normal' | 'large' }

/** Modo efetivo: escolha da pessoa; "condo" segue o padrão do condomínio. */
export function resolveMode(b: Branding | null, p: Appearance, systemDark: boolean): 'light' | 'dark' {
  const pref = p.mode === 'condo' ? (b?.theme || 'light') : p.mode;
  return pref === 'dark' || (pref === 'system' && systemDark) ? 'dark' : 'light';
}

/** Variáveis CSS para o tema (puro, testável). */
export function themeVars(b: Branding | null, p: Appearance, mode: 'light' | 'dark'): Record<string, string> {
  const pal = p.palette !== 'condo' ? paletteById(p.palette) : null;
  const v: Record<string, string> = {};
  if (mode === 'dark') {
    const d = (pal || PALETTES[0]).dark;
    Object.assign(v, { '--c-primary': d.primary, '--c-primary-fg': d.surface, '--c-secondary': d.secondary, '--c-accent': d.accent,
      '--c-bg': d.bg, '--c-surface': d.surface, '--c-surface-2': d.surface2, '--c-border': d.border });
    // Sem paleta escolhida, o destaque do condomínio continua valendo no escuro.
    if (!pal && b?.color_accent && HEX.test(b.color_accent)) v['--c-accent'] = b.color_accent;
    return v;
  }
  if (pal) {
    const l = pal.light;
    Object.assign(v, { '--c-primary': l.primary, '--c-primary-fg': onColor(l.primary), '--c-secondary': l.secondary, '--c-accent': l.accent,
      '--c-bg': l.bg, '--c-surface-2': l.surface2, '--c-border': l.border });
    return v;
  }
  if (b?.color_primary && HEX.test(b.color_primary)) { v['--c-primary'] = b.color_primary; v['--c-primary-fg'] = onColor(b.color_primary); }
  if (b?.color_secondary && HEX.test(b.color_secondary)) v['--c-secondary'] = b.color_secondary;
  if (b?.color_accent && HEX.test(b.color_accent)) v['--c-accent'] = b.color_accent;
  return v;
}

