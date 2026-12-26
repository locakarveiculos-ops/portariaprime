import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Alert, Spinner } from '../../../components/ui';
import { rpc, friendly } from '../../../lib/api';
import { useTenant, useRefreshWhileVisible } from '../../../lib/tenant';
export function useBoardData<T>(fn: string, module?: string) {
  const t = useTenant(),
    id = t.tenant.id;
  const [data, set] = useState<T | null>(null),
    [error, fail] = useState('');
  const generation = useRef(0);
  const load = useCallback(async () => {
    const gen = ++generation.current;
    try {
      const value = await rpc<T>(fn, { p_tenant: id, ...(module ? { p_module: module } : {}) });
      if (gen === generation.current) {
        set(value);
        fail('');
      }
    } catch (e) {
      if (gen === generation.current) {
        set(null);
        fail(friendly(e));
      }
    }
  }, [id, fn, module]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  useRefreshWhileVisible(load, 15000);
  return {
    data,
    load,
    fallback: error ? (
      <Alert tone="danger">
        {error}{' '}
        <button className="underline" onClick={load}>
          Tentar novamente
        </button>
      </Alert>
    ) : (
      <Spinner />
    ),
  };
}
