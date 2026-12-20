import React, { useEffect, useState } from 'react';
import { Button, Modal, Input, Alert, Field, Select } from '../../../components/ui';
import { rpc, friendly } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { dateTime } from '../../../lib/format';
import { DEMO } from '../../../demo/mode';

type Link = { id: string; name: string; status: string };
type Pair = { id: string; pair_code: string; expires_at: string };
export function GatewayPanel({ gateways, refresh }: { gateways: Link[]; refresh: () => Promise<void> }) {
  const t = useTenant();
  const [open, setOpen] = useState(false),
    [name, setName] = useState(''),
    [kind, setKind] = useState('linux'),
    [error, setError] = useState('');
  const [revoke, setRevoke] = useState(''),
    [busy, setBusy] = useState(false),
    [pair, setPair] = useState<Pair | null>(null);
  const hide = () => {
    setOpen(false);
    setPair(null);
    setError('');
    setName('');
    setRevoke('');
  };
  useEffect(() => {
    if (!pair) return;
    const timer = setTimeout(hide, Math.max(0, Date.parse(pair.expires_at) - Date.now()));
    const vis = () => {
      if (document.hidden) hide();
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [pair]);
  if (!t.can('settings') || DEMO) return null;
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (revoke) {
        await rpc('gateway_revoke', { p_tenant: t.tenant.id, p_gateway: revoke });
        hide();
      } else
        setPair(await rpc<Pair>('gateway_create', { p_tenant: t.tenant.id, p_name: name.trim(), p_kind: kind }));
      await refresh();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Gerenciar gateways
      </Button>
      {open && (
        <Modal
          title="Gateway local"
          onClose={() => {
            if (!busy) hide();
          }}
        >
          {pair ? (
            <div className="space-y-3">
              <p>Código temporário de uso único para o instalador autorizado</p>
              <strong className="font-mono text-xl tracking-widest">{pair.pair_code}</strong>
              <p className="text-sm text-muted">
                Válido até {dateTime(pair.expires_at, t.tenant.timezone)}. O código fica oculto ao fechar a janela
                ou sair da aba.
              </p>
              <Button onClick={hide}>Fechar</Button>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <Field label="Operação">
                <Select value={revoke} onChange={(e) => setRevoke(e.target.value)}>
                  <option value="">Novo pareamento</option>
                  {gateways
                    .filter((g) => g.status !== 'revoked')
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        Revogar · {g.name}
                      </option>
                    ))}
                </Select>
              </Field>
              {revoke ? (
                <Alert tone="warning">
                  Revogar encerra a comunicação do gateway selecionado e expira seus comandos pendentes. Um novo
                  pareamento será necessário.
                </Alert>
              ) : (
                <>
                  <Field label="Nome do local">
                    <Input
                      required
                      minLength={2}
                      maxLength={60}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </Field>
                  <Field label="Tipo">
                    <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                      <option value="linux">Agente Linux</option>
                      <option value="simulator">Simulador</option>
                    </Select>
                  </Field>
                </>
              )}
              {error && <Alert tone="danger">{error}</Alert>}
              <Button type="submit" variant={revoke ? 'danger' : 'primary'} loading={busy}>
                {revoke ? 'Confirmar revogação' : 'Gerar código'}
              </Button>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
