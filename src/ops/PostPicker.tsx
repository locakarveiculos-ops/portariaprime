/** Em qual posto a pessoa da equipe está. Vale por 16 horas em todas as telas de entrada. Com um posto só, não há o que escolher. */
import React, { useEffect, useState } from 'react';
import { Select, toast } from '../components/ui';
import { friendly, newKey, rpc } from '../lib/api';
import { useTenant } from '../lib/tenant';
import { DEMO } from '../demo/mode';
import type { Row } from './kit';

export function PostPicker({ onChange }: { onChange?: () => void }) {
  const t = useTenant(), on = !DEMO && t.isStaff && t.hasModule('sites'), [v, set] = useState<Row | null>(null), id = t.tenant.id;
  useEffect(() => { let live = true; set(null); if (on) rpc<Row>('ops_view', { p_tenant: id, p_area: 'sites', p_args: { mine: true } }).then((x) => { if (live) set(x); }).catch(() => {}); return () => { live = false; }; }, [on, id]);
  if (!v?.posts || v.posts.length < 2) return null;
  const pick = async (post: string) => { try { await rpc('ops_do', { p_tenant: id, p_area: 'sites', p_action: 'my_post', p_request: newKey(), p_data: { post_id: post || null } }); set({ ...v, my_post: post || null }); onChange?.(); } catch (e) { toast.error(friendly(e)); } };
  return <label className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold">Seu posto agora</span><Select className="w-auto" value={v.my_post || ''} onChange={(e) => void pick(e.target.value)}><option value="">Escolha</option>{v.posts.map((p: Row) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>{!v.my_post && <span className="text-danger">Sem posto, setores com acesso próprio recusam a entrada.</span>}</label>;
}
