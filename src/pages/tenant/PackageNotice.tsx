import React, { useCallback, useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { rpc } from '../../lib/api';
import { dateTime, unitName } from '../../lib/format';
import { useTenant } from '../../lib/tenant';
import { Alert, Badge, Button, Field, Input, Modal } from '../../components/ui';

/** Aviso do síndico para encomenda parada há 72 horas ou mais, e reabertura de exceção registrada por engano. O banco decide tudo de novo. */
export type NoticePackage = { id: string; status: string; carrier: string; unit_block: string | null; unit_label: string | null; received_at: string };
export type NoticeState = { id: string; manual_at: string | null; last_at: string | null };
type Sent = { whatsapp: number; email: number; push: number; app: number };
const HOUR = 3600_000, WAITING = ['RECEBIDA', 'ARMAZENADA'];
const hoursIn = (p: Pick<NoticePackage, 'received_at'>) => (Date.now() - new Date(p.received_at).getTime()) / HOUR;
/** Aguardando retirada há 72 horas ou mais. */
export const isLate = (p: NoticePackage) => WAITING.includes(p.status) && hoursIn(p) >= 72;
export const daysIn = (p: Pick<NoticePackage, 'received_at'>) => `há ${Math.floor(hoursIn(p) / 24)} dias`;
/** O próximo aviso manual sai 24 horas depois do último. */
const recent = (s?: NoticeState) => !!s?.manual_at && Date.now() - new Date(s.manual_at).getTime() < 24 * HOUR;

export function useNotices(tenantId: string, on: boolean) {
  const [map, setMap] = useState<Record<string, NoticeState>>({});
  const reload = useCallback(async () => {
    if (!on) return;
    const r = await rpc<NoticeState[]>('package_notice_state', { p_tenant: tenantId }).catch(() => []);
    setMap(Object.fromEntries((r || []).map((x) => [x.id, x])));
  }, [tenantId, on]);
  useEffect(() => { void reload(); }, [reload]);
  return { map, reload };
}

/** Linha de atraso com o botão: "Há 5 dias · avisado em 27/12 09:10 · Enviar aviso". */
export function LateLine({ p, state, onSend }: { p: NoticePackage; state?: NoticeState; onSend: () => void }) {
  const t = useTenant();
  if (!isLate(p)) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <Badge tone="warning">Aguardando {daysIn(p)}</Badge>
      {state?.last_at && <span className="text-muted">Último aviso: {dateTime(state.last_at, t.tenant.timezone)}</span>}
      <Button variant="secondary" className="text-xs" disabled={recent(state)} onClick={onSend} aria-label={`Enviar aviso a ${unitName(p.unit_block, p.unit_label, t.unitLabels)}`}>
        <BellRing className="w-4 h-4" aria-hidden /> {recent(state) ? 'Avisado hoje' : 'Enviar aviso'}</Button>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function sentMessage(r: Sent) {
  const parts = [r.whatsapp && `${r.whatsapp} WhatsApp`, r.email && plural(r.email, 'e-mail', 'e-mails'), r.push && plural(r.push, 'notificação push', 'notificações push'), r.app && plural(r.app, 'aviso no aplicativo', 'avisos no aplicativo')].filter(Boolean);
  return `Aviso a caminho: ${parts.join(', ')}.`;
}

export function NoticeModal({ pkg, state, onClose, onDone }: { pkg: NoticePackage; state?: NoticeState; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTenant();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const send = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { onDone(sentMessage(await rpc<Sent>('package_notice_send', { p_tenant: t.tenant.id, p_package: pkg.id }))); }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível enviar o aviso.'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Enviar aviso ao morador" onClose={() => { if (!busy) onClose(); }} footer={<>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
      <Button loading={busy} onClick={send}><BellRing className="w-4 h-4" aria-hidden /> Enviar aviso</Button></>}>
      <div className="space-y-4 text-sm">
        <p><strong>{unitName(pkg.unit_block, pkg.unit_label, t.unitLabels)}</strong> · {pkg.carrier} · na portaria {daysIn(pkg)}, desde {dateTime(pkg.received_at, t.tenant.timezone)}.</p>
        <div className="rounded-xl bg-surface-2 p-3 space-y-1"><p className="font-semibold">Mensagem</p>
          <p>Lembrete: há uma encomenda aguardando retirada na portaria desde {dateTime(pkg.received_at, t.tenant.timezone)}. Abra o app para ver o QR Code de retirada.</p></div>
        <p>Vai para os moradores da unidade por <strong>WhatsApp, e-mail, notificação push e aplicativo</strong>, conforme os contatos e as preferências de cada um.</p>
        {state?.last_at && <p className="text-muted">Último aviso: {dateTime(state.last_at, t.tenant.timezone)}.</p>}
        <p className="text-xs text-muted">Um aviso por encomenda a cada 24 horas. O WhatsApp conta na franquia do condomínio.</p>
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}

export function ReopenModal({ pkg, onClose, onDone }: { pkg: NoticePackage; onClose: () => void; onDone: () => void }) {
  const t = useTenant();
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try { await rpc('package_reopen', { p_tenant: t.tenant.id, p_package: pkg.id, p_reason: reason.trim() }); onDone(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível reabrir.'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Reabrir encomenda" onClose={() => { if (!busy) onClose(); }} footer={<>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button><Button loading={busy} disabled={reason.trim().length < 10} onClick={go}>Reabrir</Button></>}>
      <div className="space-y-4 text-sm">
        <p>{unitName(pkg.unit_block, pkg.unit_label, t.unitLabels)} · {pkg.carrier}. A encomenda volta a aguardar retirada, no mesmo local se houver vaga. Nenhum aviso é enviado.</p>
        <Field label="Motivo" hint="Mínimo de 10 caracteres. Fica no histórico."><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
