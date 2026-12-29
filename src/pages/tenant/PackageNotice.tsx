import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing } from 'lucide-react';
import { rpc } from '../../lib/api';
import { dateTime, unitName } from '../../lib/format';
import { useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { Alert, Badge, Button, Field, Input, Modal } from '../../components/ui';

/** Aviso do síndico para encomenda parada há 72 horas ou mais, e reabertura de exceção registrada por engano. O banco decide tudo de novo. */
export type NoticePackage = { id: string; status: string; carrier: string; unit_block: string | null; unit_label: string | null; received_at: string };
/** Calculado no servidor: a tela não refaz a regra das 24 horas. */
export type NoticeState = { id: string; last_at: string | null; next_at: string; can_send: boolean };
type Sent = { whatsapp: number; email: number; push: number; app: number };
const HOUR = 3600_000, WAITING = ['RECEBIDA', 'ARMAZENADA'];
const hoursIn = (p: Pick<NoticePackage, 'received_at'>) => (Date.now() - new Date(p.received_at).getTime()) / HOUR;
/** Aguardando retirada há 72 horas ou mais. */
export const isLate = (p: NoticePackage) => WAITING.includes(p.status) && hoursIn(p) >= 72;
export const daysIn = (p: Pick<NoticePackage, 'received_at'>) => `há ${Math.floor(hoursIn(p) / 24)} dias`;
/** Sem linha do servidor não há decisão: o reenvio espera nova consulta. Receber e entregar seguem normais. */
const blocked = (s?: NoticeState) => !s?.can_send;
/** Consulta parada há mais tempo que isso não vale para liberar o botão. */
const FRESH = 3 * 60_000, WAIT = 15_000;
/** "27/12 às 09:10" no fuso do condomínio. */
const when = (iso: string, timeZone: string) => new Date(iso).toLocaleString('pt-BR', { timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' às ');

export function useNotices(tenantId: string, on: boolean) {
  const [got, setGot] = useState<{ map: Record<string, NoticeState>; at: number }>({ map: {}, at: 0 }), [, tick] = useState(0), gen = useRef(0);
  const reload = useCallback(async () => {
    if (!on) return;
    const g = ++gen.current;
    // Falha, demora ou resposta fora do formato: situação desconhecida, nunca "pode enviar".
    const r = await Promise.race([rpc<NoticeState[]>('package_notice_state', { p_tenant: tenantId }), new Promise<null>((ok) => setTimeout(() => ok(null), WAIT))]).catch(() => null);
    if (g === gen.current) setGot(Array.isArray(r) ? { map: Object.fromEntries(r.map((x) => [x.id, x])), at: Date.now() } : { map: {}, at: 0 });
  }, [tenantId, on]);
  useEffect(() => { setGot({ map: {}, at: 0 }); void reload(); return () => { gen.current++; }; }, [reload]);
  useRefreshWhileVisible(reload, 60000); // volta da aba, conexão de volta e passagem do horário
  useEffect(() => { if (!on) return; const i = setInterval(() => tick((x) => x + 1), 30_000); return () => clearInterval(i); }, [on]);
  const known = got.at > 0 && Date.now() - got.at < FRESH;
  return { map: known ? got.map : {}, known, reload };
}

function Unknown({ onRetry }: { onRetry: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onRetry(); } finally { setBusy(false); } };
  return <span role="status" className="flex flex-wrap items-center gap-2">Situação do aviso não conferida. O envio fica bloqueado até conferir.<Button type="button" variant="ghost" className="text-xs" loading={busy} onClick={go}>Conferir de novo</Button></span>;
}

/** Linha de atraso: há quantos dias, último lembrete de qualquer origem, próximo horário e o botão. */
export function LateLine({ p, state, known, onRetry, onSend }: { p: NoticePackage; state?: NoticeState; known: boolean; onRetry: () => unknown; onSend: () => void }) {
  const t = useTenant();
  if (!state && !isLate(p)) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <Badge tone="warning">Aguardando {daysIn(p)}</Badge>
      {!state && <Unknown key={String(known)} onRetry={onRetry} />}
      {state?.last_at && <span className="text-muted">Último lembrete: {when(state.last_at, t.tenant.timezone)}.{!state.can_send && <> Novo aviso manual a partir de {when(state.next_at, t.tenant.timezone)}.</>}</span>}
      <Button variant="secondary" className="text-xs" disabled={blocked(state)} onClick={onSend} aria-label={`Enviar aviso a ${unitName(p.unit_block, p.unit_label, t.unitLabels)}`}>
        <BellRing className="w-4 h-4" aria-hidden /> Enviar aviso</Button>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function sentMessage(r: Sent) {
  const parts = [r.whatsapp && `${r.whatsapp} WhatsApp`, r.email && plural(r.email, 'e-mail', 'e-mails'), r.push && plural(r.push, 'notificação push', 'notificações push')].filter(Boolean);
  return [parts.length && `Aviso na fila de envio: ${parts.join(', ')}.`, r.app && `Já aparece no aplicativo de ${plural(r.app, 'morador', 'moradores')}.`].filter(Boolean).join(' ');
}

export function NoticeModal({ pkg, state, known, onClose, onDone, onRefresh }: { pkg: NoticePackage; state?: NoticeState; known: boolean; onClose: () => void; onDone: (message: string) => void; onRefresh: () => unknown }) {
  const t = useTenant();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const send = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { onDone(sentMessage(await rpc<Sent>('package_notice_send', { p_tenant: t.tenant.id, p_package: pkg.id }))); }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível enviar o aviso.'); void onRefresh(); } finally { setBusy(false); } // outro administrador ou o automático pode ter avisado agora
  };
  return (
    <Modal title="Enviar aviso ao morador" onClose={() => { if (!busy) onClose(); }} footer={<>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
      <Button loading={busy} disabled={blocked(state)} onClick={send}><BellRing className="w-4 h-4" aria-hidden /> Enviar aviso</Button></>}>
      <div className="space-y-4 text-sm">
        <p><strong>{unitName(pkg.unit_block, pkg.unit_label, t.unitLabels)}</strong> · {pkg.carrier} · na portaria {daysIn(pkg)}, desde {dateTime(pkg.received_at, t.tenant.timezone)}.</p>
        <div className="rounded-xl bg-surface-2 p-3 space-y-1"><p className="font-semibold">Mensagem</p>
          <p>Lembrete: há uma encomenda aguardando retirada na portaria desde {dateTime(pkg.received_at, t.tenant.timezone)}. Abra o app para ver o QR Code de retirada.</p></div>
        <p>Vai para os moradores da unidade por <strong>WhatsApp, e-mail, notificação push e aplicativo</strong>, conforme os contatos e as preferências de cada um.</p>
        {state?.last_at && <p className="text-muted">Último lembrete: {when(state.last_at, t.tenant.timezone)}.{!state.can_send && <> Você poderá enviar outro aviso manual em {when(state.next_at, t.tenant.timezone)}.</>}</p>}
        <p className="text-xs text-muted">O aviso manual espera 24 horas desde o último lembrete. Os lembretes automáticos seguem o intervalo do condomínio. O WhatsApp conta na franquia.</p>
        {!state && <Unknown key={String(known)} onRetry={onRefresh} />}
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
