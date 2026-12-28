/** Diálogos do kit fora de um condomínio (carteira e Super Admin): mesma confirmação, idempotência e reautenticação. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TenantContext } from '../lib/tenant';
import { friendly } from '../lib/api';
import type { Row } from './kit';

export function Bare({ id, children }: { id: string; children: React.ReactNode }) {
  const v = useMemo(() => ({ tenant: { id, name: '', slug: '', timezone: 'America/Sao_Paulo', status: 'active' }, link: { role: '' }, hasModule: () => false, can: () => false, isStaff: false }) as any, [id]);
  return <TenantContext.Provider value={v}>{children}</TenantContext.Provider>;
}
export function useRemote(read: () => Promise<Row>, write: (action: string, data: Row, request: string) => Promise<Row>, deps: unknown[]) {
  const [state, set] = useState<{ view: Row | null; error: string; at: number }>({ view: null, error: '', at: 0 }), gen = useRef(0);
  const reload = useCallback(async () => {
    const g = ++gen.current;
    try { const view = await read(); if (g === gen.current) set({ view, error: '', at: Date.now() }); }
    catch (e) { if (g === gen.current) set({ view: null, error: friendly(e), at: 0 }); }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { set({ view: null, error: '', at: 0 }); void reload(); return () => { gen.current++; }; }, [reload]);
  const run = useCallback(write, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload, run };
}
