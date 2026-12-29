import React from 'react';
import type { Row } from '../kit';

/** Texto do guia, igual na tela da visita, na conferência e no papel. */
export function GuideText({ g }: { g: Row }) {
  return <div className="space-y-4 [overflow-wrap:anywhere]">
    <section><h2 className="font-semibold">Entrada: {g.post}</h2><p>{g.entrance}</p>{g.landmark && <p className="text-muted">Referência: {g.landmark}</p>}</section>
    <section><h2 className="font-semibold">Como chegar{g.sector ? `: ${g.sector}` : ''}</h2><ol className="list-decimal pl-6 space-y-1">{String(g.steps).split('\n').filter((s) => s.trim()).map((s, i) => <li key={i}>{s.replace(/^\s*\d{1,2}[.)-]\s*/, '')}</li>)}</ol></section>
    <section><h2 className="font-semibold">Alternativa acessível</h2><p className="whitespace-pre-wrap">{g.accessible}</p></section></div>;
}
