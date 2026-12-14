import React, { useCallback, useEffect, useState } from 'react';
import { api, friendly, rpc } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '../../components/ui';

interface Channel { active: boolean; phone_id?: string; waba_id?: string | null; display_phone?: string | null; activated_at?: string;
  consent_mode?: string; templates?: Record<string, string | null> }
interface Prepared { active: boolean; displayPhone: string | null; templates: Record<string, { name: string; status: string }> }

const EVENT: Record<string, string> = {
  package_received: 'Chegada de encomenda', package_reminder: 'Lembrete de retirada', package_picked_up: 'Retirada confirmada',
  access_received: 'Cadastro recebido', access_approved: 'Cadastro aprovado', access_rejected: 'Cadastro não aprovado',
};
const STATUS: Record<string, string> = { APPROVED: 'Aprovado', PENDING: 'Em análise', REJECTED: 'Recusado', PAUSED: 'Pausado' };

/**
 * WhatsApp oficial (Meta Cloud API) do condomínio. A credencial fica só no servidor: aqui entram apenas os IDs públicos
 * da conta e do número. "Preparar" cria os modelos que faltam e aponta os recibos; "Ativar" exige modelos aprovados.
 */
export function TenantMetaChannel({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const [channel, setChannel] = useState<Channel | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [form, setForm] = useState({ wabaId: '', phoneNumberId: '', consentMode: 'registered', reason: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => rpc<Channel>('platform_meta_channel', { p_tenant: tenantId }).then((c) => {
    setChannel(c);
    if (c.active) setForm((f) => ({ ...f, wabaId: c.waba_id || '', phoneNumberId: c.phone_id || '', consentMode: c.consent_mode || 'registered' }));
  }).catch((e) => setError(friendly(e))), [tenantId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (path: string, extra: Record<string, unknown>) => {
    setBusy(true); setError('');
    try {
      const r = await api<Prepared>(path, { tenantId, ...form, ...extra });
      if (path === '/api/whatsapp/meta-connect') setPrepared(r); else setPrepared(null);
      await load();
    } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  const valid = /^\d{5,32}$/.test(form.wabaId) && /^\d{5,32}$/.test(form.phoneNumberId) && form.reason.trim().length >= 5;
  // Basta conferir o número e os modelos (mesmo em análise): cada aviso liga sozinho quando a Meta aprovar o modelo dele.
  const ready = !!prepared;

  return (
    <div className="rounded-xl border border-line p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-sm">WhatsApp oficial (API da Meta)</h3>
        {channel && <Badge tone={channel.active ? 'success' : 'neutral'}>{channel.active ? 'Ativo' : 'Não ativado'}</Badge>}
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {!channel ? <Spinner /> : channel.active && (
        <p className="text-xs text-muted">
          {channel.display_phone || 'Número registrado'} · ativo desde {dateTime(channel.activated_at)} · envio: {channel.consent_mode === 'registered' ? 'todos com WhatsApp ligado' : 'só quem autorizou pelo WhatsApp'}
          {' · '}modelos: {Object.entries(channel.templates || {}).filter(([, v]) => v).map(([k]) => EVENT[k] || k).join(', ') || 'nenhum'}
        </p>
      )}
      {canManage && channel && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run('/api/whatsapp/meta-connect', { activate: false }); }}>
          <div className="grid sm:grid-cols-2 gap-2">
            <Field label="ID da conta do WhatsApp (WABA)"><Input inputMode="numeric" value={form.wabaId} onChange={(e) => setForm({ ...form, wabaId: e.target.value.trim() })} required /></Field>
            <Field label="ID do número de telefone"><Input inputMode="numeric" value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value.trim() })} required /></Field>
          </div>
          <Field label="Quem recebe">
            <Select value={form.consentMode} onChange={(e) => setForm({ ...form, consentMode: e.target.value })}>
              <option value="registered">Todos os moradores com WhatsApp ligado no cadastro</option>
              <option value="explicit">Só quem autorizar pelo WhatsApp</option>
            </Select>
          </Field>
          <p className="text-xs text-muted">Quem responder SAIR ou desligar o WhatsApp no aplicativo deixa de receber.</p>
          <Field label="Justificativa (fica na auditoria)"><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} minLength={5} maxLength={300} required /></Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" loading={busy} disabled={!valid}>Preparar e conferir modelos</Button>
            <Button type="button" loading={busy} disabled={!valid || !ready} onClick={() => run('/api/whatsapp/meta-connect', { activate: true })}>{channel.active ? 'Atualizar canal' : 'Ativar canal'}</Button>
            {channel.active && <Button type="button" variant="ghost" loading={busy} disabled={form.reason.trim().length < 5}
              onClick={() => { if (confirm('Desligar o WhatsApp oficial deste condomínio? Os avisos voltam para a conexão anterior.')) void run('/api/whatsapp/meta-disconnect', {}); }}>Desligar</Button>}
          </div>
          <p className="text-xs text-muted">O token da Meta fica somente no servidor. Ativar não reenvia avisos anteriores. O autoatendimento do morador começa na ativação; cada aviso começa sozinho quando a Meta aprovar o modelo dele (conferido a cada 5 minutos).</p>
        </form>
      )}
      {prepared && (
        <ul className="divide-y divide-line text-sm" aria-label="Modelos na Meta">
          {Object.entries(prepared.templates).map(([k, t]) => (
            <li key={k} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
              <span>{EVENT[k] || k} <span className="font-mono text-xs text-muted">{t.name}</span></span>
              <Badge tone={t.status === 'APPROVED' ? 'success' : t.status === 'REJECTED' ? 'danger' : 'warning'}>{STATUS[t.status] || t.status}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
