import React, { useCallback, useEffect, useState } from 'react';
import { newKey, rpc } from '../../lib/api';
import { CARRIERS, dateTime, unitName } from '../../lib/format';
import { useTenant } from '../../lib/tenant';
import { useSensitive } from '../../components/Reauth';
import { Alert, Button, Field, Input, Modal, Select } from '../../components/ui';

/**
 * Correção de encomenda pela administração do condomínio.
 * O servidor decide quem pode: `package_correction_context` devolve null (ou recusa) para os demais papéis,
 * e a tela continua só com o recurso legado de rastreio. Nada aqui amplia permissão.
 */
export type CorrectionUnit = { id: string; block: string | null; label: string };
export type CorrectionEntry = { at: string; kind: string; reason: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
export type CorrectionContext = {
  version: string; finalized: boolean; unit_id: string | null; recipient_name: string | null; tracking_code: string | null; carrier: string | null;
  units: CorrectionUnit[]; history: CorrectionEntry[];
};
export type CorrectionResult = { kind: 'corrected' | 'rectified'; replayed?: boolean };

export function useCorrectionContext(tenantId: string, packageId: string) {
  const [ctx, setCtx] = useState<CorrectionContext | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const r = await rpc<CorrectionContext | null>('package_correction_context', { p_tenant: tenantId, p_package: packageId });
      setCtx(r && typeof r.version === 'string' && Array.isArray(r.units) ? r : null);
    } catch { setCtx(null); } // Recusa = sem acesso à correção; o recurso legado segue igual.
    finally { setLoading(false); }
  }, [tenantId, packageId]);
  useEffect(() => { void reload(); }, [reload]);
  return { ctx, loading, reload };
}

const KIND: Record<string, string> = { corrected: 'Correção', rectified: 'Retificação' };
const FIELD: Record<string, string> = { unit: 'Unidade', unit_id: 'Unidade', unit_label: 'Unidade', recipient_name: 'Destinatário', recipient: 'Destinatário', tracking_code: 'Rastreio', tracking: 'Rastreio', carrier: 'Transportadora' };
const blank = (v: string) => v.trim() || null;

/** Histórico de correções/retificações (somente leitura). */
export function CorrectionHistory({ ctx }: { ctx: CorrectionContext }) {
  const t = useTenant();
  const unitText = (v: unknown) => { const u = ctx.units.find((x) => x.id === v); return u ? unitName(u.block, u.label, t.unitLabels) : v == null || v === '' ? '—' : String(v); };
  if (!ctx.history.length) return <p className="text-xs text-muted">Nenhuma correção registrada nesta encomenda.</p>;
  return (
    <ul className="divide-y divide-line text-sm" aria-label="Histórico de correções">
      {ctx.history.map((h, i) => {
        const keys = Array.from(new Set([...Object.keys(h.before || {}), ...Object.keys(h.after || {})]))
          .filter(k => h.before?.[k] !== h.after?.[k] && !(k === 'unit_id' && h.after?.unit));
        return (
          <li key={`${h.at}-${i}`} className="py-2 space-y-0.5">
            <p className="font-medium">{KIND[h.kind] || h.kind} · {dateTime(h.at, t.tenant.timezone)}</p>
            {keys.map((k) => <p key={k} className="text-xs break-words">{FIELD[k] || k}: <span className="text-muted">{/unit/.test(k) ? unitText(h.before?.[k]) : String(h.before?.[k] ?? '—')}</span> → <strong>{/unit/.test(k) ? unitText(h.after?.[k]) : String(h.after?.[k] ?? '—')}</strong></p>)}
            {h.reason && <p className="text-xs text-muted break-words">Motivo: {h.reason}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function correctionMessage(r: CorrectionResult, notified: boolean) {
  if (r.replayed) return 'Esta correção já estava registrada. Nada foi repetido.';
  if (r.kind === 'rectified') return 'Retificação registrada no histórico. Baixa e comprovante preservados.';
  return notified ? 'Registro corrigido. A nova unidade será avisada pelos canais habilitados.' : 'Registro corrigido.';
}

const KNOWN = CARRIERS.filter((c) => c !== 'Outra');
/** Duas etapas: editar (com motivo) → conferir original × proposta e confirmar. Sem refazer o cadastro. */
export function PackageCorrectionModal({ tenantId, packageId, ctx, onBack, onReload, onDone }: {
  tenantId: string; packageId: string; ctx: CorrectionContext; onBack: () => void; onReload: () => Promise<void>; onDone: (r: CorrectionResult, notified: boolean) => void;
}) {
  const t = useTenant();
  const [unit, setUnit] = useState(ctx.unit_id || '');
  const [recipient, setRecipient] = useState(ctx.recipient_name || '');
  const [tracking, setTracking] = useState(ctx.tracking_code || '');
  const [carrier, setCarrier] = useState(ctx.carrier || '');
  const [other, setOther] = useState(!!ctx.carrier && !KNOWN.includes(ctx.carrier));
  const [typed, setReason] = useState<string | null>(null);
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [ack, setAck] = useState(false);
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { guard, dialog } = useSensitive('Trocar a unidade da encomenda exige confirmar sua senha.');

  const unitText = (id: string | null) => {
    if (!id) return '—';
    const u = ctx.units.find((x) => x.id === id);
    return u ? unitName(u.block, u.label, t.unitLabels) : 'Unidade atual (fora da lista de ativas)';
  };
  const currentListed = !ctx.unit_id || ctx.units.some((u) => u.id === ctx.unit_id);
  const unitChanged = (unit || null) !== (ctx.unit_id || null);
  const changes: [string, string, string][] = [
    ...(unitChanged ? [['Unidade', unitText(ctx.unit_id), unitText(unit || null)] as [string, string, string]] : []),
    ...(blank(recipient) !== (ctx.recipient_name || null) ? [['Destinatário', ctx.recipient_name || '—', blank(recipient) || '—'] as [string, string, string]] : []),
    ...(blank(carrier) !== (ctx.carrier || null) ? [['Transportadora', ctx.carrier || '—', blank(carrier) || '—'] as [string, string, string]] : []),
    ...(blank(tracking) !== (ctx.tracking_code || null) ? [['Rastreio', ctx.tracking_code || '—', blank(tracking) || '—'] as [string, string, string]] : []),
  ];
  const notify = unitChanged && !ctx.finalized;
  // Motivo já preenchido com o que mudou; pode ser reescrito.
  const reason = typed ?? (changes.length ? `${ctx.finalized ? 'Retificação' : 'Correção'} do registro da portaria: ${changes.map(([l]) => l.toLowerCase()).join(', ')}.` : '');
  const reasonOk = reason.trim().length >= 10;
  const valid = changes.length > 0 && reasonOk && !!blank(carrier) && !!unit;
  const verb = ctx.finalized ? 'retificação' : 'correção';

  const review = () => { if (!valid) return; setRequest(newKey()); setAck(false); setError(''); setStep('confirm'); };
  const send = guard(async () => {
    const r = await rpc<CorrectionResult>('package_correct', {
      p_tenant: tenantId, p_package: packageId, p_version: ctx.version, p_request: request, p_reason: reason.trim(),
      p_unit: unit, p_recipient: blank(recipient), p_tracking: blank(tracking), p_carrier: blank(carrier), p_notify: notify,
    });
    onDone(r, notify && !r.replayed);
  });
  const confirm = async () => {
    if (busy || (notify && !ack)) return;
    setBusy(true); setError('');
    try { await send(); } catch (e) { setError(e instanceof Error ? e.message : `Não foi possível registrar a ${verb}.`); } finally { setBusy(false); }
  };
  const reload = async () => { setBusy(true); try { await onReload(); } finally { setBusy(false); } };

  return <>
    <Modal title={ctx.finalized ? 'Retificar registro' : 'Corrigir registro'} step={step === 'edit' ? 'Etapa 1 de 2 · Alterações e motivo' : 'Etapa 2 de 2 · Conferir e confirmar'}
      onClose={() => { if (!busy) onBack(); }} footer={step === 'edit' ? <>
        <Button variant="secondary" onClick={onBack}>Voltar</Button>
        <Button onClick={review} disabled={!valid}>Revisar {verb}</Button>
      </> : <>
        <Button variant="secondary" disabled={busy} onClick={() => setStep('edit')}>Voltar e editar</Button>
        <Button loading={busy} disabled={notify && !ack} onClick={confirm}>Confirmar {verb}</Button>
      </>}>
      {step === 'edit' ? (
        <div className="space-y-4">
          {ctx.finalized
            ? <Alert tone="info">Encomenda finalizada: a {verb} fica visível no histórico. Baixa, assinatura, fotos, PDF e comprovante não mudam e nenhum aviso é reenviado.</Alert>
            : <p className="text-sm text-muted">Corrige o registro desta encomenda sem refazer o cadastro. Situação, guarda, local e horários não mudam.</p>}
          <Field label="Unidade" hint={ctx.finalized ? undefined : 'Ao trocar, a unidade anterior perde o acesso e a nova é avisada.'}>
            <Select value={unit} onChange={(e) => setUnit(e.target.value)}>
              {!ctx.unit_id && <option value="">Escolha a unidade</option>}
              {!currentListed && <option value={ctx.unit_id!}>{unitText(ctx.unit_id)}</option>}
              {ctx.units.map((u) => <option key={u.id} value={u.id}>{unitName(u.block, u.label, t.unitLabels)}{u.id === ctx.unit_id ? ' (atual)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Destinatário"><Input value={recipient} maxLength={120} onChange={(e) => setRecipient(e.target.value)} /></Field>
          <Field label="Transportadora" error={blank(carrier) ? null : 'Informe a transportadora.'}>
            <Select value={other ? 'Outra' : carrier} onChange={(e) => { const o = e.target.value === 'Outra'; setOther(o); setCarrier(o ? '' : e.target.value); }}>
              {!other && !carrier && <option value="">Escolha a transportadora</option>}
              {CARRIERS.map((c) => <option key={c} value={c}>{c === 'Outra' ? 'Outra (digitar)' : c}{c === ctx.carrier ? ' (atual)' : ''}</option>)}
            </Select></Field>
          {other && <Field label="Nome da transportadora"><Input value={carrier} maxLength={40} onChange={(e) => setCarrier(e.target.value)} /></Field>}
          <Field label="Código de rastreio" hint="Deixe em branco se a etiqueta não tem rastreio."><Input value={tracking} maxLength={80} onChange={(e) => setTracking(e.target.value)} /></Field>
          <Field label={`Motivo da ${verb} (obrigatório)`} hint="Mínimo de 10 caracteres. Fica no histórico da encomenda.">
            <Input value={reason} maxLength={300} required onChange={(e) => setReason(e.target.value)} />
          </Field>
          {changes.length === 0 && <p className="text-xs text-muted" role="status">Altere ao menos um campo para continuar.</p>}
        </div>
      ) : (
        <div className="space-y-4">
          <dl className="space-y-2" aria-label="Original e proposta">
            {changes.map(([label, before, after]) => (
              <div key={label} className="rounded-xl border border-line p-3 text-sm">
                <dt className="font-semibold">{label}</dt>
                <dd className="break-words">Original: <span className="text-muted">{before}</span></dd>
                <dd className="break-words">Proposta: <strong>{after}</strong></dd>
              </div>
            ))}
          </dl>
          <p className="text-sm break-words"><span className="font-semibold">Motivo:</span> {reason.trim()}</p>
          {ctx.finalized
            ? <Alert tone="info">Será acrescentada uma retificação ao histórico. A encomenda não é reaberta e nada é reenviado.</Alert>
            : notify ? <>
              <Alert tone="warning">Troca de unidade: QR e links de retirada anteriores deixam de valer, a unidade anterior perde o acesso e avisos ainda não enviados a ela são cancelados. Os moradores da nova unidade recebem o aviso pelos canais habilitados. Avisos já entregues não podem ser recolhidos.</Alert>
              <label className="flex items-center gap-3 min-h-11 text-sm cursor-pointer">
                <input type="checkbox" className="w-5 h-5 shrink-0" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                Confirmo a troca de unidade e o aviso aos moradores da nova unidade
              </label>
            </> : <Alert tone="info">Sem novo aviso aos moradores.</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
          {error && <Button variant="secondary" className="w-full" disabled={busy} onClick={reload}>Recarregar dados da encomenda</Button>}
        </div>
      )}
    </Modal>
    {dialog}
  </>;
}
