import React, { useCallback, useEffect, useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '../../components/ui';

type Mode = 'current' | 'shadow' | 'hybrid' | 'local' | 'economy';
interface Policy { tenant_id: string; tenant_name: string; mode: Mode; shadow_sample_pct: number; hybrid_pct: number; hybrid_batch: boolean; gemini_daily_limit: number; gemini_monthly_limit: number }
interface Overview {
  global_on: boolean;
  pilot: { tenant_id: string; name: string; slug: string; effective_mode: Mode; effective_sample_pct: number } | null;
  non_current_outside_pilot: number;
  policies: Policy[];
  history: { tenant_id: string; mode_before: string | null; mode_after: string; reason: string; changed_at: string }[];
}
interface Stats {
  total: number; by_status: Record<string, number>; by_flow: Record<string, number>; drop_reasons: Record<string, number>;
  verdicts: { agree: number; disagree: number; abstained: number; unverified: number; would_call_gemini: number };
  engine_ms: { n: number; p50: number | null; p95: number | null }; phone_ms: null; last_done_at: string | null;
  engine_versions: string[]; gemini_real_calls: number;
}

const MODE: Record<Mode, string> = { current: 'Atual (Gemini)', shadow: 'Comparação silenciosa', hybrid: 'Híbrido assistido', local: 'Só local', economy: 'Bancada' };
const n = (v: unknown) => (typeof v === 'number' ? v : 0);
const ms = (v: number | null | undefined) => (typeof v === 'number' ? `${(v / 1000).toFixed(1)} s` : '—');

/**
 * Piloto do OCR local (PaddleOCR variante B) — um único condomínio, definido no servidor pelo id. O Gemini continua sendo a
 * resposta oficial na comparação silenciosa; este painel não anuncia economia. "Voltar ao Gemini" vale na hora, sem deploy.
 */
export default function OcrPilotPanel({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<Overview | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [pct, setPct] = useState('10');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const o = await rpc<Overview>('platform_ocr_policies');
      setData(o);
      setStats(o.pilot ? await rpc<Stats>('platform_ocr_shadow_stats', { p_tenant: o.pilot.tenant_id, p_days: 30 }) : null);
    } catch (e) { setError(friendly(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (label: string, fn: string, args: Record<string, unknown>, warn: string) => {
    if (busy) return;
    if (reason.trim().length < 5) { setError('Informe o motivo (mínimo 5 caracteres).'); return; }
    if (!confirm(`${label}?\n\n${warn}`)) return;
    setBusy(true); setError(''); setNotice('');
    try { await rpc(fn, { ...args, p_reason: reason.trim() }); setReason(''); setNotice(`${label}: feito.`); await load(); }
    catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };

  const pilot = data?.pilot || null;
  const policy = pilot ? data?.policies.find((p) => p.tenant_id === pilot.tenant_id) : undefined;
  const sample = Math.max(1, Math.min(100, Number(pct) || 10));

  return <Card className="space-y-4" data-tour="platform-ocr-pilot">
    <div className="space-y-1">
      <h2 className="font-semibold">OCR local (piloto)</h2>
      <p className="text-sm text-muted">Leitor próprio de etiquetas em teste num único condomínio. Na comparação silenciosa o Gemini continua respondendo ao porteiro e o gasto normal continua; nada aqui é economia realizada.</p>
    </div>
    {error && <Alert tone="danger">{error}</Alert>}{notice && <Alert tone="success">{notice}</Alert>}
    {!data ? (!error && <Spinner />) : <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Chave geral:</span><Badge tone={data.global_on ? 'success' : 'danger'}>{data.global_on ? 'Ligada' : 'Desligada (todos no atual)'}</Badge>
        <span className="ml-2">Condomínio do piloto:</span>
        {pilot ? <Badge tone="accent">{pilot.name}</Badge> : <Badge tone="neutral">Nenhum (todos no atual)</Badge>}
        {pilot && <Badge tone={pilot.effective_mode === 'current' ? 'neutral' : 'warning'}>{MODE[pilot.effective_mode]}{pilot.effective_mode === 'shadow' ? ` · ${pilot.effective_sample_pct}%` : ''}</Badge>}
      </div>
      {data.non_current_outside_pilot > 0 && <Alert tone="danger">Há {data.non_current_outside_pilot} política(s) fora do modo atual em condomínio que não é o piloto. O servidor ignora (ficam no atual), mas revise.</Alert>}
      {policy?.mode === 'hybrid' && <p className="text-sm">Híbrido: {policy.hybrid_pct}% das leituras individuais{policy.hybrid_batch ? ' e lotes' : ' (lotes no fluxo atual)'}.</p>}

      {stats && <div className="space-y-2 text-sm" aria-live="polite">
        <h3 className="font-medium">Comparação silenciosa — últimos 30 dias</h3>
        <ul className="grid gap-1 sm:grid-cols-2">
          <li>Amostras: {n(stats.total)} (concluídas {n(stats.by_status.done)}, na fila {n(stats.by_status.queued) + n(stats.by_status.running)}, descartadas {n(stats.by_status.dropped)}, sem foto {n(stats.by_status.unavailable)}, erro {n(stats.by_status.failed)})</li>
          <li>Individual {n(stats.by_flow.single)} · Lote {n(stats.by_flow.batch)}</li>
          <li>Motor (servidor): p50 {ms(stats.engine_ms.p50)} · p95 {ms(stats.engine_ms.p95)} (n={n(stats.engine_ms.n)})</li>
          <li>No celular: não medido na comparação silenciosa</li>
          <li>Com gabarito humano: certas {n(stats.verdicts.agree)} · <strong>erradas {n(stats.verdicts.disagree)}</strong> · sem sugestão {n(stats.verdicts.abstained)}</li>
          <li>Sem gabarito (não contam como acerto): {n(stats.verdicts.unverified)}</li>
          <li>Reservas simuladas (iriam ao Gemini): {n(stats.verdicts.would_call_gemini)}</li>
          <li>Chamadas reais ao Gemini pelos caminhos novos: {n(stats.gemini_real_calls)}</li>
          <li>Última leitura experimental: {stats.last_done_at ? new Date(stats.last_done_at).toLocaleString('pt-BR') : 'nenhuma ainda'}</li>
          <li>Motivos de descarte: {Object.entries(stats.drop_reasons).map(([k, v]) => `${k} ${v}`).join(', ') || 'nenhum'}</li>
          <li>Versão do leitor: {stats.engine_versions.join(', ') || '—'}</li>
        </ul>
      </div>}

      {canManage ? <div className="space-y-3 border-t border-line pt-3">
        <Field label="Motivo da alteração" hint="Obrigatório; fica no histórico e na auditoria."><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: impacto no Tubarão, voltar ao Gemini" /></Field>
        <div className="flex flex-wrap gap-2">
          {pilot && pilot.effective_mode !== 'current' && <Button variant="danger" disabled={busy} onClick={() => act('Voltar ao Gemini', 'platform_ocr_revert', { p_tenant: pilot.tenant_id },
            'O condomínio volta ao fluxo atual na hora e a comparação pendente é descartada. Operações oficiais em andamento não são afetadas.')}>Voltar ao Gemini</Button>}
          {data.global_on
            ? <Button variant="secondary" disabled={busy} onClick={() => act('Desligar a chave geral', 'platform_ocr_global_set', { p_on: false }, 'Todos os condomínios ficam no fluxo atual imediatamente.')}>Desligar chave geral</Button>
            : <Button variant="secondary" disabled={busy} onClick={() => act('Religar a chave geral', 'platform_ocr_global_set', { p_on: true }, 'Volta a valer a política de cada condomínio (só o piloto pode sair do atual).')}>Religar chave geral</Button>}
          {pilot && pilot.effective_mode === 'current' && <>
            <Input aria-label="Amostragem da comparação (%)" className="w-24" type="number" min={1} max={100} value={pct} onChange={(e) => setPct(e.target.value)} />
            <Button disabled={busy} onClick={() => act(`Ligar a comparação silenciosa a ${sample}%`, 'platform_ocr_policy_set',
              { p_tenant: pilot.tenant_id, p_cfg: { mode: 'shadow', shadow_sample_pct: sample, shadow_max_pending: 20, shadow_max_per_hour: 30 } },
              `Só ${pilot.name}. O Gemini continua respondendo ao porteiro. Confirme antes: serviço na Oracle pronto, conexão autenticada testada e monitoramento do Tubarão ativo.`)}>Ligar comparação silenciosa</Button>
          </>}
        </div>
        <p className="text-xs text-muted">O híbrido assistido não é liberado por este botão: exige os critérios do guia (docs/OCR_PILOTO_AZALEIA.md) e decisão explícita.</p>
      </div> : <Alert>Somente quem gerencia módulos altera o piloto.</Alert>}

      {data.history.length > 0 && <details className="text-sm"><summary className="cursor-pointer">Histórico de alterações</summary>
        <ul className="mt-2 space-y-1">{data.history.slice(0, 15).map((h, i) => <li key={i}>{new Date(h.changed_at).toLocaleString('pt-BR')}: {h.mode_before || '—'} → {h.mode_after} · {h.reason}</li>)}</ul>
      </details>}
    </>}
  </Card>;
}
