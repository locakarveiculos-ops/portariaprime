import React from 'react';
import { useSindicoTheme } from '../lib/sindico-theme';

/** Espera do painel do síndico já no tema escolhido, antes de a tela montar. */
export function SindicoSplash({ children }: { children: React.ReactNode }) {
  const dark = useSindicoTheme() === 'dark';
  return <div style={{ minHeight: '100vh', background: dark ? '#091628' : '#F2F5FA', '--c-muted': dark ? '#B4C5DA' : '#516682' } as React.CSSProperties}>{children}</div>;
}
