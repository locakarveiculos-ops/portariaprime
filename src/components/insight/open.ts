import type React from 'react';

/** Pedido de detalhe de um cartão. Os números do cartão abrem na hora; o aprofundamento vem do servidor. */
export interface InsightRequest {
  /** Chave de `painel_detalhe`. Sem chave, vale o conteúdo local. */
  card?: string; args?: Record<string, unknown>;
  title: string; value?: React.ReactNode; hint?: React.ReactNode; tone?: 'action' | 'warning' | 'danger' | 'neutral'; icon?: React.ElementType;
  /** Destino de sempre do cartão: continua a um toque de distância. */
  href?: string; hrefLabel?: string;
  /** Detalhe já calculado na tela. */
  local?: import('./logic').InsightData;
  /** O que a tela já sabe do mesmo conjunto (série, comparação, regra): completa a resposta do servidor. */
  extra?: Partial<import('./logic').InsightData>;
  /** Indicador de uma área: o que ele mede, o que fazer e o que está em volta dele. */
  note?: { calc?: string; plan?: import('./logic').Decision; facts?: [string, React.ReactNode][]; lines?: { title: string; rows: { title: string; sub?: string; tag?: [string, string?] }[] }; more?: React.ReactNode };
  /** Registro de uma área: conteúdo e ações da própria lista, mais a trilha de quem fez o quê. */
  record?: { area: string; id?: string; facts: string[]; tags: [string, string?][]; more?: React.ReactNode; actions?: (close: (then?: () => void) => void) => React.ReactNode };
  /** Abre direto num caso (linha da atividade recente). */
  item?: import('./logic').InsightItem;
  from?: DOMRect | null;
}
type Listener = (r: InsightRequest) => void;
let host: Listener | null = null;
const watchers = new Set<() => void>();
export const setInsightHost = (fn: Listener | null) => { host = fn; watchers.forEach((w) => w()); };
export const insightReady = () => !!host;
export const watchInsight = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };
export const openInsight = (r: InsightRequest) => host?.(r);

/** Clique simples abre o pop-up; Ctrl, Cmd, Shift e botão do meio seguem para o endereço, como em qualquer link. */
export function insightClick(r: Omit<InsightRequest, 'from'>) {
  return (e: React.MouseEvent<HTMLElement>) => {
    if (!host || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return false;
    e.preventDefault(); host({ ...r, from: e.currentTarget.getBoundingClientRect() }); return true;
  };
}
