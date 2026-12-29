/** Gráfico de consumo por hora com a faixa esperada. Também aparece no chamado da Manutenção. */
import React, { useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { useTenant } from '../../lib/tenant';
import { Row, Tools } from '../kit';

export const MEASURE: Record<string, string> = { m3: 'm³', L: 'L', kWh: 'kWh' };
export const num = (n: unknown, d = 2) => (n == null ? 'sem dado' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: d }));
const QUALITY: Record<string, string> = { ok: 'Medido', inicio: 'Primeira leitura', reinicio: 'Contador recomeçou', lacuna: 'Lacuna: sem consumo por hora', fora_da_faixa: 'Valor impossível: ignorado', sem_calibracao: 'Calibração vencida' };

export function ConsumptionChart({ points, measure, x, label }: { points: Row[]; measure: string; x: Tools; label: string }) {
  const W = 640, H = 160, L = 4, B = 6, list = points || [], u = MEASURE[measure] || measure; if (list.length < 2) return <p className="text-sm text-muted">Sem leituras suficientes para o gráfico.</p>;
  const t0 = Date.parse(list[0].at), t1 = Date.parse(list[list.length - 1].at), top = Math.max(0.1, ...list.flatMap((p) => [Number(p.r) || 0, p.m != null ? Number(p.m) + Number(p.b) : 0])) * 1.08;
  const X = (p: Row) => L + ((Date.parse(p.at) - t0) / (t1 - t0 || 1)) * (W - L - 6), Y = (v: number) => H - B - (v / top) * (H - B - 8), out = list.filter((p) => p.d), based = list.filter((p) => p.m != null);
  // Leitura sem consumo interrompe a linha: lacuna não é zero.
  const runs = list.reduce<Row[][]>((a, p) => { if (p.r == null) a.push([]); else a[a.length - 1].push(p); return a; }, [[]]).filter((r) => r.length);
  const band = based.length > 1 ? [...based.map((p) => `${X(p).toFixed(1)},${Y(Number(p.m) + Number(p.b)).toFixed(1)}`), ...[...based].reverse().map((p) => `${X(p).toFixed(1)},${Y(Math.max(0, Number(p.m) - Number(p.b))).toFixed(1)}`)].join(' ') : '';
  return <figure className="space-y-2">
    <div className="relative pl-10">{[0, 0.5, 1].map((f) => <span key={f} aria-hidden className="absolute left-0 w-9 text-right text-xs text-muted -translate-y-1/2" style={{ top: `${(Y((top / 1.08) * f) / H) * 100}%` }}>{num((top / 1.08) * f, 1)}</span>)}<svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={`${label}: consumo por hora de ${x.when(list[0].at)} a ${x.when(list[list.length - 1].at)}. ${out.length ? `${out.length} leitura(s) fora da faixa esperada.` : 'Nenhuma leitura fora da faixa esperada.'}`}>
      {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W - 6} y1={Y((top / 1.08) * f)} y2={Y((top / 1.08) * f)} stroke="var(--c-border)" /></g>)}
      {band && <polygon points={band} fill="var(--c-success)" opacity="0.18" />}
      {runs.map((r, i) => <polyline key={i} points={r.map((p) => `${X(p).toFixed(1)},${Y(Number(p.r)).toFixed(1)}`).join(' ')} fill="none" stroke="var(--c-text)" strokeWidth="1.75" strokeLinejoin="round" />)}
      {out.map((p) => <circle key={p.at} cx={X(p)} cy={Y(Number(p.r))} r="4" fill="var(--c-danger)" stroke="var(--c-surface)" />)}
    </svg></div><p className="flex justify-between gap-2 pl-10 text-xs text-muted" aria-hidden><span>{x.when(list[0].at)}</span><span className="text-right">{x.when(list[list.length - 1].at)}</span></p>
    <figcaption className="text-xs text-muted">{u} por hora. Área verde: faixa esperada para o mesmo dia da semana e hora. Pontos vermelhos: fora da faixa. Linha interrompida: sem leitura.</figcaption>
    <details className="text-sm"><summary className="cursor-pointer min-h-11 content-center">Ver leituras</summary><div className="overflow-x-auto max-h-64"><table className="w-full text-left"><thead><tr><th className="p-1">Horário</th><th className="p-1">Leitura</th><th className="p-1">Por hora</th><th className="p-1">Esperado</th><th className="p-1">Qualidade</th></tr></thead><tbody>{[...list].reverse().slice(0, 48).map((p) => <tr key={p.at} className="border-t border-line"><td className="p-1">{x.when(p.at)}</td><td className="p-1">{num(p.v, 3)}</td><td className="p-1">{num(p.r)}{p.d ? ' · fora da faixa' : ''}</td><td className="p-1">{p.m == null ? 'sem base' : `${num(p.m)} ± ${num(p.b)}`}</td><td className="p-1">{QUALITY[p.q] || p.q}</td></tr>)}</tbody></table></div></details>
  </figure>;
}

/** No chamado aberto por desvio: busca o gráfico só quando a pessoa abre, e só com o recurso ligado. */
export function OrderChart({ order, x }: { order: Row; x: Tools }) {
  const t = useTenant(), [c, setC] = useState<Row | null>(null), [error, setError] = useState('');
  if (!t.hasModule('consumption_watch') || order.origin !== 'falha' || !/^Consumo fora do padrão/.test(order.title)) return null;
  const load = () => rpc<Row>('ops_view', { p_tenant: t.tenant.id, p_area: 'consumption_watch', p_args: { ref: order.id } }).then((r) => (r.case ? setC(r.case) : setError('Gráfico não encontrado.')), (e) => setError(friendly(e)));
  return <details onToggle={(e) => { if (e.currentTarget.open && !c) void load(); }}><summary className="cursor-pointer min-h-11 content-center font-semibold">Ver gráfico do consumo</summary>{c ? <ConsumptionChart points={c.evidence} measure={c.measure} x={x} label={c.meter} /> : <p className="text-sm text-muted" role="status">{error || 'Carregando…'}</p>}</details>;
}
