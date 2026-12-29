/** Cartões e números que abrem o pop-up da administração. Sem o pop-up montado (portaria, morador), ficam como texto comum. */
import React, { useSyncExternalStore } from 'react';
import { Card } from '../ui';
import { type InsightRequest, insightReady, openInsight, watchInsight } from './open';

export const useInsight = () => useSyncExternalStore(watchInsight, insightReady, () => false);
export const plainText = (n: React.ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(plainText).join('') : React.isValidElement(n) ? plainText((n.props as any).children) : '');
/** Abre o detalhe de um número com a leitura escrita para ele. A leitura só é baixada no primeiro toque. */
export async function openNumber(e: React.MouseEvent<HTMLElement>, title: string, value: React.ReactNode, note: NonNullable<InsightRequest['note']>, look: Partial<InsightRequest> = {}) {
  const from = e.currentTarget.getBoundingClientRect(), { NOTES, planOf } = await import('../../ops/notes').catch(() => ({ NOTES: {} as Record<string, any>, planOf: () => undefined })), own = NOTES[title], plan = note.plan || planOf(own, plainText(value));
  openInsight({ title, value, from, tone: plan?.tone === 'warning' || plan?.tone === 'danger' ? plan.tone : 'neutral', ...look, note: { ...note, calc: note.calc || own?.calc, plan } });
}
/** Cartão inteiro como botão quando há pop-up; senão, cartão comum. */
export function OpenCard({ title, value, note, tone, className = '', children }: { title: string; value?: React.ReactNode; note: NonNullable<InsightRequest['note']>; tone?: InsightRequest['tone']; className?: string; children: React.ReactNode }) {
  const ready = useInsight(); if (!ready) return <Card className={className}>{children}</Card>;
  return <div className={'relative rounded-2xl border border-line bg-surface p-4 shadow-sm ' + className} data-insight="cartao">{children}<button type="button" className="absolute inset-0 rounded-2xl" aria-haspopup="dialog" aria-label={`Ver detalhe de ${title}`} onClick={(e) => void openNumber(e, title, value, note, tone ? { tone } : {})} /></div>;
}
