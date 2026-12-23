import React from 'react';
import { Spinner } from '../../components/ui';
import { useAdminTheme } from './admin-theme';

/** Espera de /admin já no tema escolhido (antes de o estilo da área carregar): evita o clarão inicial. */
export default function AdminSplash() {
  const dark = useAdminTheme() === 'dark';
  return <div style={{ minHeight: '100vh', background: dark ? '#0E1018' : '#F4F5FA', '--c-muted': dark ? '#B1BACE' : '#4C5874' } as React.CSSProperties}><Spinner /></div>;
}
