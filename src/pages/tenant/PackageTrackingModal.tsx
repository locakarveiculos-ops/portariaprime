import React, { useState } from 'react';
import { rpc } from '../../lib/api';
import { PackagePhotos } from '../../components/PhotoGallery';
import { Alert, Button, Field, Input, Modal } from '../../components/ui';

export type TrackingItem = { id: string; tracking_code: string | null; carrier: string };
export function PackageTrackingModal({ tenantId, item, onClose, onSaved }: { tenantId: string; item: TrackingItem; onClose: () => void; onSaved: (tracking: string | null) => void }) {
  const [value, setValue] = useState(item.tracking_code ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (saving) return;
    setSaving(true); setError('');
    try {
      const result = await rpc<string | null>('package_edit_tracking', { p_tenant: tenantId, p_package: item.id, p_expected: item.tracking_code, p_tracking: value });
      onSaved(result);
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar o rastreio.'); }
    finally { setSaving(false); }
  };
  return <Modal title="Foto e rastreio" onClose={() => { if (!saving) onClose(); }} footer={<>
    <Button variant="secondary" disabled={saving} onClick={onClose}>Voltar</Button>
    <Button loading={saving} disabled={(value.trim() || null) === item.tracking_code} onClick={save}>Salvar rastreio</Button></>}>
    <div className="space-y-4"><p className="text-sm">Transportadora: {item.carrier}</p>
      <PackagePhotos packageId={item.id} detailed />
      <Field label="Código de rastreio" hint="Confira a etiqueta. Deixe em branco para remover um código incorreto."><Input value={value} maxLength={80} onChange={e => setValue(e.target.value)} /></Field>
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  </Modal>;
}
