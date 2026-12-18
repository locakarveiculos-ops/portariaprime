import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ShieldCheck } from 'lucide-react';
import { api, newKey, rpc } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { dateTime } from '../../../lib/format';
import { DEMO } from '../../../demo/mode';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner, toast, useAction } from '../../../components/ui';
import { useSensitive } from '../../../components/Reauth';

type Notice = { id: string; kind: string; status: string; created_at: string; recipients_total: number; term_version: string; change_summary: string;
  available: number; opened: number; acknowledged: number; pending: number; push_accepted: number; push_failed: number; push_queued: number };
type Admin = { tenant: { id: string; name: string; timezone: string }; enabled: boolean; version: number; retention_days: number; legal_basis: string | null;
  controller_contact: string | null; request_channel: string | null; assessment: string | null; enabled_at: string | null; updated_at: string | null;
  updated_by: string | null; notice_pending: boolean; emergency_stop: boolean; term: { version: string; published_at: string; has_section: boolean } | null;
  active_residents: number; contacts_without_account: number; notices: Notice[]; history: { action: string; at: string }[] };
type Preview = { missing: string[]; section: string | null; notice: string | null; diff: string; recipients: number; effective_at: string };

const BASIS: Record<string, string> = { consentimento: 'Consentimento de quem retira', legitimo_interesse: 'Legítimo interesse (segurança das entregas)',
  exercicio_regular_direitos: 'Exercício regular de direitos (contestações)' };
const HIST: Record<string, string> = { 'pickup_photo.enabled': 'Ativada', 'pickup_photo.disabled': 'Desativada', 'pickup_photo.changed': 'Alterada',
  'pickup_photo.viewed': 'Foto consultada', 'pickup_photo.choice': 'Escolha na retirada', 'pickup_photo.retry': 'Reprocessamento',
  'pickup_photo.notice_failed': 'Falha ao publicar aviso', 'pickup_photo.deleted_early': 'Exclusão antecipada' };
const MISSING: Record<string, string> = { legal_basis: 'base legal', controller_contact: 'contato do responsável', request_channel: 'canal para pedidos',
  assessment: 'avaliação de necessidade', retention_days: 'prazo' };

/**
 * Configurações → Encomendas → Foto na retirada. Só o síndico (permissão "settings") liga/desliga a do PRÓPRIO
 * condomínio. Ativar publica nova versão do termo de privacidade e avisa cada morador ativo no app (uma transação).
 */
export function PickupPhotoCard() {
  const t = useTenant();
  const [data, setData] = useState<Admin | null>(null);
  const [ready, setReady] = useState<{ storage: boolean; emergency: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ retention: 90, basis: '', contact: '', channel: '', assessment: '' });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [logs, setLogs] = useState<any[] | null>(null);
  const idem = useRef(newKey());
  const { busy, run } = useAction();
  const { guard, dialog } = useSensitive('Ativar ou alterar a foto na retirada publica um novo aviso de privacidade aos moradores. Confirme sua identidade.');

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await rpc<Admin>('pickup_photo_admin', { p_tenant: t.tenant.id });
      setData(d);
      setForm({ retention: d.retention_days, basis: d.legal_basis || '', contact: d.controller_contact || '', channel: d.request_channel || '', assessment: d.assessment || '' });
      setReady(await api('/api/receipts/photo-readiness', { tenantId: t.tenant.id }).catch(() => ({ storage: false, emergency: false })));
    } catch (e: any) { setError(e.message); }
  }, [t.tenant.id]);
  useEffect(() => { if (!DEMO) void load(); }, [load]);

  if (DEMO) return <Card className="p-4"><p className="text-sm">Foto na retirada: indisponível na demonstração.</p></Card>;
  if (error && !data) return <div className="space-y-3"><Alert tone="danger">{error}</Alert><Button variant="secondary" onClick={load}>Tentar novamente</Button></div>;
  if (!data) return <Spinner />;

  const openPreview = () => run(async () => {
    const p = await rpc<Preview>('pickup_photo_preview', { p_tenant: t.tenant.id, p_retention: form.retention, p_legal_basis: form.basis || null,
      p_controller_contact: form.contact, p_request_channel: form.channel, p_assessment: form.assessment });
    idem.current = newKey();   // nova intenção de ativar = nova operação; repetir o mesmo clique reaproveita esta
    setPreview(p);
  });
  const activate = guard(async () => {
    const r = await api('/api/receipts/photo-activate', { tenantId: t.tenant.id, expectedVersion: data.version, retentionDays: form.retention,
      legalBasis: form.basis, controllerContact: form.contact, requestChannel: form.channel, assessment: form.assessment, idem: idem.current });
    setPreview(null);
    toast.success(r.unchanged ? 'Nada mudou: nenhuma versão nova.' : `Ativada. Aviso disponível para ${r.recipients} morador(es).`);
    await load();
  });
  const deactivate = guard(async () => {
    const r = await api('/api/receipts/photo-deactivate', { tenantId: t.tenant.id, expectedVersion: data.version, idem: newKey() });
    setConfirmOff(false);
    toast.info(r.notice_published === false ? 'Coleta desligada. O aviso aos moradores ficou pendente: use "Reprocessar falhas".' : 'Coleta desligada e moradores avisados.');
    await load();
  });
  const retry = () => run(async () => { const r = await rpc('pickup_photo_retry', { p_tenant: t.tenant.id }); toast.success(`Reprocessado: ${r.push_requeued} aviso(s) de celular de novo na fila.`); await load(); });
  const blocked = !ready?.storage ? 'O armazenamento privado das fotos (Cloudflare R2) ainda não está configurado pela plataforma. A função não pode ser ativada.'
    : ready.emergency || data.emergency_stop ? 'Função suspensa temporariamente pela plataforma.' : null;

  return (
    <Card className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold flex items-center gap-2"><Camera className="w-5 h-5" aria-hidden /> Foto na retirada</h2>
        <Badge tone={data.enabled ? 'success' : 'neutral'}>{data.enabled ? 'Ativada' : 'Desativada'}</Badge>
      </div>
      <p className="text-sm">Condomínio: <strong>{data.tenant.name}</strong></p>
      <p className="text-sm text-muted">Opcional para quem retira: na tela da portaria ela escolhe “Continuar com foto” ou “Continuar sem foto”. Só você, síndico, consulta a foto de uma retirada, com motivo registrado. Prazo de guarda máximo: 90 dias.</p>
      {data.enabled && <p className="text-sm">Desde {dateTime(data.enabled_at!, t.tenant.timezone)} · prazo {data.retention_days} dias · responsável pela última alteração: {data.updated_by || '—'}</p>}
      {data.term && <p className="text-sm">Termo de privacidade vigente: versão {data.term.version} ({dateTime(data.term.published_at, t.tenant.timezone)}){data.term.has_section ? ' · inclui a seção “Foto na retirada de encomendas”' : ''}.</p>}
      {data.notice_pending && <Alert tone="warning">A coleta está desligada, mas o aviso aos moradores ficou pendente. Toque em “Reprocessar falhas”.</Alert>}
      {blocked && !data.enabled && <Alert tone="warning">{blocked}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Prazo de guarda (dias)" hint="Até 90. Reduzir vale para as próximas fotos."><Input type="number" min={1} max={90} value={form.retention}
          onChange={(e) => setForm({ ...form, retention: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })} /></Field>
        <Field label="Base legal (definida pelo condomínio)"><Select value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value })}>
          <option value="">Escolha…</option>{Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Contato do responsável pelo tratamento"><Input value={form.contact} maxLength={200} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="E-mail ou telefone da administração" /></Field>
        <Field label="Canal para pedidos de acesso e outros direitos"><Input value={form.channel} maxLength={200} onChange={(e) => setForm({ ...form, channel: e.target.value })} placeholder="Ex.: e-mail da administração ou atendimento presencial" /></Field>
      </div>
      <Field label="Por que a foto é necessária e proporcional?" hint="Mínimo 20 caracteres. Entra no aviso de privacidade.">
        <textarea className="w-full rounded-lg border border-line bg-surface p-2 text-sm min-h-20" maxLength={1000} value={form.assessment} onChange={(e) => setForm({ ...form, assessment: e.target.value })} />
      </Field>
      <p className="text-xs text-muted">Antes de ativar, confirme com o responsável jurídico a base legal e os operadores (Portaria Prime, Vercel, Supabase e Cloudflare). Os dados podem ser tratados fora do Brasil; o sistema não declara conformidade jurídica automática.</p>

      <div className="flex flex-wrap gap-2">
        <Button onClick={openPreview} loading={busy} disabled={!!blocked}><ShieldCheck className="w-4 h-4" /> {data.enabled ? 'Salvar alterações' : 'Ativar'}</Button>
        {data.enabled && <Button variant="secondary" onClick={() => setConfirmOff(true)}>Desativar</Button>}
        {(data.notice_pending || data.notices.some((n) => n.push_failed > 0)) && <Button variant="secondary" onClick={retry} loading={busy}>Reprocessar falhas</Button>}
        <Button variant="ghost" onClick={() => run(async () => setLogs(await rpc('pickup_photo_access_list', { p_tenant: t.tenant.id })))}>Registros de consulta</Button>
      </div>

      {data.notices.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">Acompanhar comunicados</h3>
          <p className="text-xs text-muted">Moradores ativos: {data.active_residents} · cadastros sem conta de acesso: {data.contacts_without_account} (recebem o aviso ao entrar pela primeira vez).</p>
          <ul className="divide-y divide-line text-sm">
            {data.notices.map((n) => (
              <li key={n.id} className="py-2">
                <p className="font-medium">{dateTime(n.created_at, t.tenant.timezone)} · versão {n.term_version} {n.status === 'published' ? <Badge tone="success">vigente</Badge> : <Badge>anterior</Badge>}</p>
                <p className="text-xs text-muted">{n.change_summary}</p>
                <p className="text-xs">Disponível para {n.available} · abriram {n.opened} · ciência registrada {n.acknowledged} · pendentes {n.pending} · celular: aceito {n.push_accepted}, na fila {n.push_queued}, falhas {n.push_failed}</p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">“Aceito” no celular significa que o serviço de notificação recebeu o envio, não que a pessoa leu.</p>
        </div>
      )}
      {data.history.length > 0 && <details className="text-sm"><summary className="cursor-pointer underline">Histórico de alterações</summary>
        <ul className="mt-2 space-y-1">{data.history.filter((h) => h.action !== 'pickup_photo.choice').slice(0, 20).map((h, i) => <li key={i}>{dateTime(h.at, t.tenant.timezone)} · {HIST[h.action] || h.action}</li>)}</ul></details>}

      {preview && (
        <Modal title={data.enabled ? 'Salvar alterações da foto na retirada' : 'Ativar foto na retirada'} onClose={() => setPreview(null)} wide
          footer={<><Button variant="secondary" onClick={() => setPreview(null)}>Cancelar</Button>
            <Button onClick={() => run(activate)} loading={busy} disabled={preview.missing.length > 0}>Ativar e avisar moradores</Button></>}>
          <div className="space-y-3 text-sm">
            <p><strong>{data.tenant.name}</strong> · vigência a partir de {dateTime(preview.effective_at, t.tenant.timezone)} · {preview.recipients} morador(es) ativo(s) receberão o aviso no app.</p>
            {preview.missing.length > 0 && <Alert tone="warning">Complete: {preview.missing.map((m) => MISSING[m] || m).join(', ')}.</Alert>}
            <p>{preview.diff}</p>
            {preview.section && <><h3 className="font-semibold">Texto que entra no termo de privacidade</h3><pre className="whitespace-pre-wrap rounded-lg bg-surface-2 p-3 text-xs">{preview.section}</pre></>}
            {preview.notice && <><h3 className="font-semibold">Mensagem no app de cada morador</h3><p className="rounded-lg bg-surface-2 p-3">{preview.notice}</p></>}
          </div>
        </Modal>
      )}
      {confirmOff && (
        <Modal title="Desativar foto na retirada" onClose={() => setConfirmOff(false)}
          footer={<><Button variant="secondary" onClick={() => setConfirmOff(false)}>Cancelar</Button><Button onClick={() => run(deactivate)} loading={busy}>Desativar e avisar moradores</Button></>}>
          <p className="text-sm">Novas fotos param imediatamente em {data.tenant.name}. Fotos já feitas seguem o prazo de exclusão de cada uma. A retirada sem foto continua normal.</p>
        </Modal>
      )}
      {logs && (
        <Modal title="Registros de consulta de fotos" onClose={() => setLogs(null)}>
          {logs.length === 0 ? <p className="text-sm">Nenhuma consulta registrada.</p> : <ul className="text-sm divide-y divide-line">
            {logs.map((l, i) => <li key={i} className="py-1">{dateTime(l.at, t.tenant.timezone)} · {l.by} · {l.result === 'allowed' ? 'permitida' : 'negada'} · {l.category || '—'}{l.case_ref ? ` · caso ${l.case_ref}` : ''}</li>)}
          </ul>}
        </Modal>
      )}
      {dialog}
    </Card>
  );
}
