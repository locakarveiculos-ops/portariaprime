// Temas: paletas com contraste WCAG AA, modo efetivo (pessoa > condomínio > aparelho) e variáveis aplicadas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrast, onColor, PALETTES, resolveMode, themeVars } from '../src/lib/theme-core.ts';

const TEXT_LIGHT = '#18283A', MUTED_LIGHT = '#526174', TEXT_DARK = '#F2EFE8', MUTED_DARK = '#A9B4C2';

test('paletas: texto, botões e destaques com contraste mínimo (AA)', () => {
  assert.ok(PALETTES.length >= 6);
  for (const p of PALETTES) {
    const l = p.light, d = p.dark;
    // Claro: botão primário (texto na cor de contraste), botão secundário com texto branco, texto sobre o fundo.
    assert.ok(contrast(l.primary, onColor(l.primary)) >= 4.5, `${p.id} primária clara`);
    assert.ok(contrast(l.secondary, '#FFFFFF') >= 4.5, `${p.id} secundária clara com texto branco`);
    for (const bg of [l.bg, l.surface2, '#FFFFFF']) {
      assert.ok(contrast(TEXT_LIGHT, bg) >= 4.5, `${p.id} texto claro`);
      assert.ok(contrast(MUTED_LIGHT, bg) >= 4.5, `${p.id} texto secundário claro sobre ${bg}`);
      assert.ok(contrast(l.primary, bg) >= 4.5, `${p.id} item ativo (primária) sobre ${bg}`);
    }
    // Escuro: texto e item ativo sobre as superfícies; botão primário (texto = superfície).
    for (const bg of [d.bg, d.surface, d.surface2]) {
      assert.ok(contrast(TEXT_DARK, bg) >= 4.5, `${p.id} texto escuro`);
      assert.ok(contrast(MUTED_DARK, bg) >= 4.5, `${p.id} texto secundário escuro sobre ${bg}`);
      assert.ok(contrast(d.primary, bg) >= 4.5, `${p.id} item ativo escuro sobre ${bg}`);
    }
    assert.ok(contrast(d.primary, d.surface) >= 4.5, `${p.id} botão primário escuro`);
  }
});

test('modo efetivo: escolha da pessoa vence; "padrão do condomínio" segue a marca; sistema segue o aparelho', () => {
  const b = { theme: 'dark' };
  assert.equal(resolveMode(b, { mode: 'condo', palette: 'condo', text: 'normal' }, false), 'dark');
  assert.equal(resolveMode(b, { mode: 'light', palette: 'condo', text: 'normal' }, true), 'light');
  assert.equal(resolveMode({ theme: 'light' }, { mode: 'system', palette: 'condo', text: 'normal' }, true), 'dark');
  assert.equal(resolveMode({ theme: 'system' }, { mode: 'condo', palette: 'condo', text: 'normal' }, false), 'light');
  assert.equal(resolveMode(null, { mode: 'condo', palette: 'condo', text: 'normal' }, true), 'light');
});

test('variáveis: cores do condomínio no claro; paleta pessoal substitui; escuro usa superfícies próprias', () => {
  const b = { color_primary: '#123456', color_secondary: '#0E7490', color_accent: '#C8AB78' };
  const condo = themeVars(b, { mode: 'condo', palette: 'condo', text: 'normal' }, 'light');
  assert.equal(condo['--c-primary'], '#123456'); assert.equal(condo['--c-primary-fg'], '#FFFFFF');
  const oceano = themeVars(b, { mode: 'condo', palette: 'oceano', text: 'normal' }, 'light');
  assert.equal(oceano['--c-primary'], '#0B3D5C'); assert.equal(oceano['--c-bg'], '#F3F7FA');
  const dark = themeVars(b, { mode: 'dark', palette: 'condo', text: 'normal' }, 'dark');
  assert.equal(dark['--c-bg'], '#0B1622'); assert.equal(dark['--c-accent'], '#C8AB78'); assert.equal(dark['--c-primary-fg'], dark['--c-surface']);
  const ruim = themeVars({ color_primary: 'vermelho' }, { mode: 'condo', palette: 'condo', text: 'normal' }, 'light');
  assert.equal(ruim['--c-primary'], undefined, 'cor inválida é ignorada');
});
