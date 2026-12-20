import React, { useCallback, useEffect, useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { useSensitive } from '../../components/Reauth';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '../../components/ui';

/**
 * Designação, pelo responsável da plataforma, do síndico que pode corrigir encomendas deste condomínio.
 * Sem escolha automática: a conta sai sempre de um clique explícito, mesmo com um único administrador.
 * O banco revalida papel, sessão recente e vínculo ativo em cada ação; a tela só reflete o retorno.
 */
type Admin = { user_id: string; name: string };
type Mandate = { user_id: string; name: string; starts_at: string; ends_at: string; revoked_at: string | null };
type Data = { admins: Admin[]; mandates: Mandate[]; tomorrow?: string; timezone?: string };
const state = (m: Mandate): ['Vigente' | 'Revogado' | 'Encerrado' | 'Agendado', 'success' | 'neutral' | 'warning'] => {
  const now = Date.now();
  if (m.revoked_at) return ['Revogado', 'neutral'];
  if (new Date(m.ends_at).getTime() <= now) return ['Encerrado', 'neutral'];
  if (new Date(m.starts_at).getTime() > now) return ['Agendado', 'warning'];
  return ['Vigente', 'success'];
};

export function TenantPackageMandates({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [user, setUser] = useState('');
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState<Mandate | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [busy, setBusy] = useState(false);
  const { guard, dialog } = useSensitive('Designar ou revogar o síndico que corrige encomendas exige confirmar sua senha.');

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await rpc<Data | null>('platform_package_mandates', { p_tenant: tenantId });
      setData({ admins: r?.admins || [], mandates: r?.mandates || [], tomorrow:r?.tomorrow, timezone:r?.timezone });
    } catch (e) { setError(friendly(e)); setData({ admins: [], mandates: [] }); }
  }, [tenantId]);
  useEffect(() => { void load(); }, [load]);

  const tomorrow = data?.tomorrow || '';
  const chosen = data?.admins.find((a) => a.user_id === user) || null;
  const reasonOk = reason.trim().length >= 10;
  const canReview = !!chosen && !!until && until >= tomorrow && reasonOk;

  const exec = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await guard(fn)(); } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  const designate = () => exec(async () => {
    await rpc('platform_package_mandate_set', { p_tenant: tenantId, p_user: user, p_until: until, p_reason: reason.trim() });
    setNotice(`${chosen?.name} designado(a) até ${until.split('-').reverse().join('/')}.`);
    setUser(''); setUntil(''); setReason(''); setConfirming(false);
    await load();
  });
  const revoke = () => exec(async () => {
    if (!revoking) return;
    await rpc('platform_package_mandate_set', { p_tenant: tenantId, p_user: revoking.user_id, p_until: null, p_reason: revokeReason.trim() });
    setNotice(`Designação de ${revoking.name} revogada.`);
    setRevoking(null); setRevokeReason('');
    await load();
  });

  return (
    <section className="rounded-xl border border-line p-3 space-y-3" aria-label="Síndico designado para correções">
      <div className="space-y-1">
        <h3 className="font-semibold text-sm">Síndico designado para corrigir encomendas</h3>
        <p className="text-xs text-muted">Só quem for designado aqui corrige unidade, destinatário, transportadora e rastreio de encomendas de {tenantName}. Cada ação exige senha recente e fica auditada.</p>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {!data ? <Spinner /> : <>
        {data.mandates.length ? (
          <ul className="divide-y divide-line text-sm" aria-label="Designações">
            {data.mandates.map((m) => { const [label, tone] = state(m); return (
              <li key={`${m.user_id}-${m.starts_at}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0"><p className="font-medium break-words">{m.name}</p>
                  <p className="text-xs text-muted">{dateTime(m.starts_at, data.timezone)} até {dateTime(new Date(Date.parse(m.ends_at)-1000).toISOString(), data.timezone)}{m.revoked_at ? ` · revogada em ${dateTime(m.revoked_at, data.timezone)}` : ''}</p>
                  <Badge tone={tone}>{label}</Badge></div>
                {(label === 'Vigente' || label === 'Agendado') && <Button variant="ghost" disabled={busy} onClick={() => { setRevoking(m); setRevokeReason(''); setConfirming(false); }}>Revogar</Button>}
              </li>
            ); })}
          </ul>
        ) : <p className="text-xs text-muted">Nenhum síndico designado. Sem designação, ninguém corrige encomendas por este recurso.</p>}

        {revoking && <div className="rounded-xl border border-danger/30 p-3 space-y-3">
          <p className="text-sm">Revogar a designação de <strong>{revoking.name}</strong> a partir de agora.</p>
          <Field label="Motivo da revogação (auditoria)" hint="Mínimo de 10 caracteres."><Input value={revokeReason} maxLength={300} onChange={(e) => setRevokeReason(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => setRevoking(null)}>Cancelar</Button>
            <Button variant="danger" loading={busy} disabled={revokeReason.trim().length < 10} onClick={revoke}>Confirmar revogação</Button>
          </div>
        </div>}

        <div className="space-y-3 border-t border-line pt-3">
          <p className="font-semibold text-sm">Designar síndico</p>
          {data.admins.length === 0 && <Alert tone="warning">Nenhum administrador ativo identificado neste condomínio. Cadastre o síndico como administrador antes de designar; nenhuma conta é escolhida automaticamente.</Alert>}
          {!confirming ? <>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Administrador ativo"><Select value={user} disabled={!data.admins.length || busy} onChange={(e) => setUser(e.target.value)}>
                <option value="">Escolha o administrador</option>
                {data.admins.map((a) => <option key={a.user_id} value={a.user_id}>{a.name}</option>)}
              </Select></Field>
              <Field label="Vigente até" hint="Começa agora e termina no fim do dia escolhido."><Input type="date" value={until} min={tomorrow} disabled={busy} onChange={(e) => setUntil(e.target.value)} /></Field>
            </div>
            <Field label="Motivo da designação (auditoria)" hint="Mínimo de 10 caracteres. Ex.: ata da assembleia, pedido formal do síndico."><Input value={reason} maxLength={300} disabled={busy} onChange={(e) => setReason(e.target.value)} /></Field>
            <Button variant="secondary" disabled={!canReview || busy} onClick={() => { setConfirming(true); setRevoking(null); setNotice(''); }}>Revisar designação</Button>
          </> : <div className="rounded-xl border border-line p-3 space-y-3">
            <p className="text-sm">Designar <strong>{chosen?.name}</strong> para corrigir encomendas de <strong>{tenantName}</strong>, de agora até <strong>{until.split('-').reverse().join('/')}</strong>.</p>
            <p className="text-xs text-muted break-words">Motivo: {reason.trim()}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Voltar</Button>
              <Button loading={busy} onClick={designate}>Confirmar designação</Button>
            </div>
          </div>}
        </div>
      </>}
      {dialog}
    </section>
  );
}
