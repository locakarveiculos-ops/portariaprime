import React, { useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { friendly, rpc } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { dateTime } from '../../../lib/format';
import { Alert, toast } from '../../../components/ui';
import { ConfirmDialog, Facts, Note } from '../../../components/desk';
import { Identity, stay } from './visit';

export interface Leaving { id: string; visitor_name: string; unit: string; kind: string; checked_in_at: string }

/**
 * Única confirmação da saída, usada em Visitantes e na Central. “Voltar” não grava; “Confirmar saída” chama visitor_check_out
 * uma vez. `gone`: outro posto já encerrou a visita enquanto o pop-up estava aberto.
 */
export function ExitDialog({ visit, gone, onClose, onDone }: { visit: Leaving; gone?: boolean; onClose: () => void; onDone: () => Promise<unknown> | void }) {
  const t = useTenant();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const sent = useRef(false);
  const leave = async () => {
    if (sent.current) return;
    sent.current = true; setBusy(true); setError('');
    try {
      const r = await rpc<{ checked_out_at?: string; replayed?: boolean } | null>('visitor_check_out', { p_tenant: t.tenant.id, p_visit: visit.id });
      if (r?.replayed) toast.info(`A saída de ${visit.visitor_name} já tinha sido registrada em ${dateTime(r.checked_out_at, t.tenant.timezone)}.`); else toast.success('Saída registrada.');
      await onDone(); onClose();
    } catch (e) { setError(friendly(e)); void onDone(); } finally { sent.current = false; setBusy(false); }
  };
  return (
    <ConfirmDialog title="Registrar saída?" confirm="Confirmar saída" busy={busy} disabled={gone} onConfirm={() => void leave()} onClose={onClose}>
      <Identity name={visit.visitor_name} unit={visit.unit} kind={visit.kind} />
      <Facts rows={visit.checked_in_at ? [['Entrou em', dateTime(visit.checked_in_at, t.tenant.timezone)], ['Tempo no local', stay(visit.checked_in_at)]] : []} />
      {error && <Alert tone="danger">{error}</Alert>}
      {gone ? <Alert tone="warning">A saída desta pessoa já foi registrada em outro atendimento. A lista foi atualizada.</Alert>
        : <Note icon={LogOut}>Confirme que esta pessoa já saiu. O registro fica no histórico.</Note>}
    </ConfirmDialog>
  );
}
