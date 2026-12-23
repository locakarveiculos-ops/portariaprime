/**
 * Pontos de encaixe do visual Prime (portaria e morador). Fora dele o contexto é nulo: o painel do síndico usa
 * as mesmas telas de encomendas e visitantes sem nenhuma mudança.
 */
import React, { createContext, useContext, useSyncExternalStore } from 'react';
import art from './encomendas-prime.jpg';

export type PrimeProfile = 'porteiro' | 'morador';
/** `invites`: convites da moldura (avisos no aparelho, tutorial) que a tela principal da portaria mostra abaixo da faixa. */
export const PrimeContext = createContext<{ profile: PrimeProfile; invites?: React.ReactNode } | null>(null);
export const usePrime = () => useContext(PrimeContext);

// O tema em vigor já é decidido por src/lib/theme.ts (pessoa › condomínio › aparelho); aqui só se lê o resultado.
const watch = (l: () => void) => { const o = new MutationObserver(l); o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); return () => o.disconnect(); };
export const useDarkTheme = () => useSyncExternalStore(watch, () => document.documentElement.dataset.theme === 'dark', () => false);

/** Faixa de destaque: sempre escura, nos dois temas. A arte é decorativa e não ocupa espaço no fluxo. */
export function PrimeHero({ eyebrow, heading, detail, children, ...rest }: {
  eyebrow?: React.ReactNode; heading: React.ReactNode; detail?: React.ReactNode; children?: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...rest} data-plain={!children || undefined} className="pr-hero">
      <img src={art} alt="" aria-hidden width={768} height={512} decoding="async" draggable={false} className="pr-hero-art" />
      <div className="pr-hero-text">
        {eyebrow && <p className="pr-hero-eyebrow">{eyebrow}</p>}
        {heading}
        {detail && <p className="pr-hero-detail">{detail}</p>}
      </div>
      {children && <div className="pr-hero-actions">{children}</div>}
    </section>
  );
}

/** Andamento do passo a passo, com as etapas reais do fluxo. O texto da etapa continua no título do pop-up. */
export function PrimeSteps({ at, of }: { at: number; of: number }) {
  const prime = usePrime();
  if (!prime) return null;
  return <div className="pr-steps" aria-hidden>{Array.from({ length: of }, (_, i) => <span key={i} data-on={i < at || undefined} />)}</div>;
}
