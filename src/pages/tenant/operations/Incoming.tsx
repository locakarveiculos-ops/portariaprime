import React, { useCallback, useEffect, useState } from 'react';
import { rpc } from '../../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../../lib/tenant';
import { onLink } from '../../../lib/router';

export function Incoming({ area }: { area: string }) {
  const t = useTenant(),
    [show, setShow] = useState(false);
  const enabled = area !== 'interfonia' && t.hasModule('intercom');
  const load = useCallback(() => {
    if (!enabled) {
      setShow(false);
      return;
    }
    rpc<boolean>('prime_ringing', { p_tenant: t.tenant.id })
      .then(setShow)
      .catch(() => setShow(false));
  }, [t.tenant.id, enabled]);
  useEffect(() => {
    load();
  }, [load]);
  useRefreshWhileVisible(load, 10000);
  if (!show || !enabled) return null;
  return (
    <a
      href={'/c/' + t.tenant.slug + '/interfonia'}
      onClick={onLink}
      role="alert"
      className="block bg-primary text-primary-fg rounded-xl p-3 mb-3 font-semibold"
    >
      Chamada recebida · Abrir interfone
    </a>
  );
}
