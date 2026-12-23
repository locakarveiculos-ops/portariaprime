import React from 'react';
import { useSindicoTheme } from '../lib/sindico-theme';

/** Espera do painel do síndico já no tema escolhido, antes de a tela montar. */
export function SindicoSplash({ children }: { children: React.ReactNode }) {
  const dark = useSindicoTheme() === 'dark';
  return <div style={{ minHeight: '100vh', background: dark ? '#081425' : '#F1F5FA', '--c-muted': dark ? '#B2C4DE' : '#536580' } as React.CSSProperties}>{children}</div>;
}
