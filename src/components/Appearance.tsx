// Aparência pessoal (neste aparelho): claro/escuro/sistema, paleta e tamanho do texto.
// Vale para moradores e equipe; o padrão é seguir o tema e as cores definidos pelo condomínio.
import React, { useSyncExternalStore, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Monitor, Moon, Palette, Sun, Building2, Type } from 'lucide-react';
import { getAppearance, PALETTES, setAppearance, subscribeAppearance, type ModePref } from '../lib/theme';
import { Modal } from './ui';
import { usePortalHost } from './portal-host';
import { SindicoThemePicker } from '../pages/tenant/atlantico/context';
import { useDarkTheme, usePrime } from '../pages/prime/context';

export const useAppearance = () => useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);

const MODES: [ModePref, string, React.ElementType][] = [
  ['condo', 'Padrão do condomínio', Building2], ['light', 'Claro', Sun], ['dark', 'Escuro', Moon], ['system', 'Seguir o aparelho', Monitor],
];

function Option({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: React.ReactNode; label?: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={label} onClick={onClick}
      className={`relative flex items-center gap-2 rounded-xl border px-3 min-h-12 text-sm font-medium text-left transition-colors ${on ? 'border-primary ring-2 ring-primary/30 bg-surface' : 'border-line bg-surface hover:bg-surface-2'}`}>
      {children}
      {on && <Check className="w-4 h-4 ml-auto text-primary shrink-0" aria-hidden />}
    </button>
  );
}

export function AppearancePanel() {
  const a = useAppearance();
  return (
    <div className="space-y-5">
      <SindicoThemePicker />
      <section aria-labelledby="ap-modo" className="space-y-2">
        <h3 id="ap-modo" className="text-sm font-semibold">Tema</h3>
        <div role="radiogroup" aria-labelledby="ap-modo" className="grid grid-cols-2 gap-2">
          {MODES.map(([id, label, Icon]) => <Option key={id} on={a.mode === id} onClick={() => setAppearance({ mode: id })}><Icon className="w-4 h-4 shrink-0" aria-hidden />{label}</Option>)}
        </div>
      </section>
      <section aria-labelledby="ap-cores" className="space-y-2">
        <h3 id="ap-cores" className="text-sm font-semibold">Cores</h3>
        <div role="radiogroup" aria-labelledby="ap-cores" className="grid sm:grid-cols-2 gap-2">
          <Option on={a.palette === 'condo'} onClick={() => setAppearance({ palette: 'condo' })}>
            <span className="flex gap-0.5" aria-hidden>{['var(--c-primary)', 'var(--c-secondary)', 'var(--c-accent)'].map((c, i) => <span key={i} className="h-5 w-5 rounded-full border-2 border-surface" style={{ background: c }} />)}</span>
            Cores do condomínio
          </Option>
          {PALETTES.map((p) => (
            <Option key={p.id} on={a.palette === p.id} onClick={() => setAppearance({ palette: p.id })} label={p.name}>
              <span className="flex gap-0.5" aria-hidden>{[p.light.primary, p.light.secondary, p.light.accent].map((c) => <span key={c} className="h-5 w-5 rounded-full border-2 border-surface" style={{ background: c }} />)}</span>
              <span className="truncate">{p.name}</span>
            </Option>
          ))}
        </div>
      </section>
      <section aria-labelledby="ap-texto" className="space-y-2">
        <h3 id="ap-texto" className="text-sm font-semibold">Tamanho do texto</h3>
        <div role="radiogroup" aria-labelledby="ap-texto" className="grid grid-cols-2 gap-2">
          <Option on={a.text === 'normal'} onClick={() => setAppearance({ text: 'normal' })}><Type className="w-4 h-4" aria-hidden />Normal</Option>
          <Option on={a.text === 'large'} onClick={() => setAppearance({ text: 'large' })}><Type className="w-5 h-5" aria-hidden /><span className="text-base">Maior</span></Option>
        </div>
      </section>
      <p className="text-xs text-muted">Vale só neste aparelho e para você. O padrão segue a marca definida pela administração do condomínio.</p>
    </div>
  );
}

/** Botão do cabeçalho que abre a aparência. */
export function AppearanceButton({ className = '' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const host = usePortalHost();
  const dark = useDarkTheme();
  // Portaria e morador: o botão mostra o tema em vigor (sol/lua); as opções abertas são as mesmas.
  const Icon = usePrime() ? (dark ? Moon : Sun) : Palette;
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label="Aparência: tema e cores" title="Aparência"
      className={`min-h-11 min-w-11 grid place-items-center rounded-xl text-muted hover:text-text hover:bg-surface-2 ${className}`}><Icon className="w-5 h-5" aria-hidden /></button>
    {/* Portal: o botão fica em cabeçalhos fixos (camada própria); o pop-up precisa ficar acima de tudo. */}
    {open && createPortal(<Modal title="Aparência" onClose={() => setOpen(false)}><AppearancePanel /></Modal>, host)}
  </>;
}
