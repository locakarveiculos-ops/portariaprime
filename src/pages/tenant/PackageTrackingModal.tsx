import React, { useState } from 'react';
import { rpc } from '../../lib/api';
import { PackagePhotos } from '../../components/PhotoGallery';
import { Alert, Button, Field, Input, Modal, Spinner } from '../../components/ui';
import { CorrectionHistory, correctionMessage, PackageCorrectionModal, useCorrectionContext, type CorrectionResult } from './PackageCorrection';

export type TrackingItem = { id: string; tracking_code: string | null; carrier: string; status?: string };
export function PackageTrackingModal({ tenantId, item, edit = false, onClose, onSaved, onCorrected }: {
  /** `edit` abre direto na correção do registro. */
  tenantId: string; item: TrackingItem; edit?: boolean; onClose: () => void; onSaved: (tracking: string | null) => void;
  /** Correção/retificação pela administração concluída (mensagem pronta para o aviso). */
  onCorrected?: (result: CorrectionResult, message: string) => void;
}) {
  const [value, setValue] = useState(item.tracking_code ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [correcting, setCorrecting] = useState(edit);
  const correction = useCorrectionContext(tenantId, item.id);
  const save = async () => {
    if (saving) return;
    setSaving(true); setError('');
    try {
      const result = await rpc<string | null>('package_edit_tracking', { p_tenant: tenantId, p_package: item.id, p_expected: item.tracking_code, p_tracking: value });
      onSaved(result);
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar o rastreio.'); }
    finally { setSaving(false); }
  };
  const ctx = correction.ctx;
  const final = ctx?.finalized || ['RETIRADA','CANCELADA','DEVOLVIDA','EXTRAVIADA'].includes(item.status || '');
  if (correcting && ctx) return <PackageCorrectionModal key={ctx.version} tenantId={tenantId} packageId={item.id} ctx={ctx}
    onBack={() => { if (edit) onClose(); else setCorrecting(false); }} onReload={correction.reload}
    onDone={(r, notified) => { const message = correctionMessage(r, notified); if (onCorrected) onCorrected(r, message); else onSaved(item.tracking_code); }} />;
  if (correcting && correction.loading) return <Modal title="Corrigir registro" onClose={onClose}><Spinner /></Modal>;
  return <Modal title="Foto e rastreio" onClose={() => { if (!saving) onClose(); }} footer={<>
    <Button variant="secondary" disabled={saving} onClick={onClose}>Voltar</Button>
    {!final && <Button loading={saving} disabled={(value.trim() || null) === item.tracking_code} onClick={save}>Salvar rastreio</Button>}</>}>
    <div className="space-y-4"><p className="text-sm">Transportadora: {item.carrier}</p>
      <PackagePhotos packageId={item.id} detailed />
      {final ? <p className="text-sm">Rastreio original: {item.tracking_code || '—'}</p> :
        <Field label="Código de rastreio" hint="Confira a etiqueta. Deixe em branco para remover um código incorreto."><Input value={value} maxLength={80} onChange={e => setValue(e.target.value)} /></Field>}
      {error && <Alert tone="danger">{error}</Alert>}
      {ctx && <section className="rounded-xl border border-line p-3 space-y-3" aria-label="Correção do registro">
        <div className="space-y-1">
          <h3 className="font-semibold text-sm">{ctx.finalized ? 'Retificação do registro' : 'Correção do registro'}</h3>
          <p className="text-xs text-muted">{ctx.finalized
            ? 'Encomenda finalizada: só é possível acrescentar uma retificação ao histórico. O comprovante não muda.'
            : 'Você pode corrigir unidade, destinatário, transportadora e rastreio sem refazer o cadastro.'}</p>
        </div>
        <Button variant="secondary" className="w-full" disabled={saving} onClick={() => setCorrecting(true)}>{ctx.finalized ? 'Retificar registro' : 'Corrigir registro'}</Button>
        <details className="text-sm"><summary className="cursor-pointer min-h-11 py-3 font-medium">Histórico de correções ({ctx.history.length})</summary><CorrectionHistory ctx={ctx} /></details>
      </section>}
    </div>
  </Modal>;
}
