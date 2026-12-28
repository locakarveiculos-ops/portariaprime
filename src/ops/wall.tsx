/** Mosaico ampliado e movimento da câmera. O limite vem do que foi medido na instalação; sem medição, continuam 4 canais. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ZoomIn, ZoomOut } from 'lucide-react';
import { Alert, Button, Select } from '../components/ui';
import { api, friendly, rpc } from '../lib/api';
import { useTenant } from '../lib/tenant';
import { Row } from './kit';

export const SIZES = [1, 4, 9, 16, 32], ASSUMED = 2000;
/** Sem medição do canal, conta 2 Mbps: melhor recusar um canal a mais do que travar todos. */
export const load = (ids: string[], devices: Row[]) => ids.reduce((n, id) => n + (devices.find((d) => d.id === id)?.bitrate_kbps ?? ASSUMED), 0);
export function useWall() {
  const { tenant } = useTenant(), [v, set] = useState<{ max: number; budget: number; devices: Row[] }>({ max: 4, budget: 0, devices: [] }), [size, resize] = useState(4);
  useEffect(() => { let on = true; set({ max: 4, budget: 0, devices: [] }); resize(4); rpc<Row>('ops_view', { p_tenant: tenant.id, p_area: 'devices' }).then((r) => { if (on && r?.mosaic) set({ max: r.mosaic.max_tiles, budget: r.mosaic.budget_kbps, devices: r.devices || [] }); }).catch(() => {}); return () => { on = false; }; }, [tenant.id]);
  const fits = (ids: string[]) => ids.length <= size && (ids.length <= 4 || !v.budget || load(ids, v.devices) <= v.budget);
  return { ...v, size, resize, fits, used: (ids: string[]) => load(ids, v.devices) };
}
const mb = (k: number) => (k / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
export function WallSize({ wall, selected, trim }: { wall: ReturnType<typeof useWall>; selected: string[]; trim: (n: number) => void }) {
  if (wall.max <= 4) return null;
  const blocked = selected.length >= 4 && selected.length < wall.size && !wall.fits([...selected, '']);
  return <div className="flex flex-wrap items-center gap-3 text-sm"><Select className="w-auto" aria-label="Tamanho do mosaico" value={wall.size} onChange={(e) => { const n = Number(e.target.value); wall.resize(n); trim(n); }}>{SIZES.filter((n) => n <= wall.max).map((n) => <option key={n} value={n}>{n === 1 ? '1 canal' : `${n} canais`}</option>)}</Select><span className="text-muted">Banda estimada: {mb(wall.used(selected))} de {mb(wall.budget)} Mbps</span>{blocked && <Alert tone="warning">Limite de banda medido neste local. Feche um canal para abrir outro.</Alert>}</div>;
}
export const wallClass = (n: number, size: number) => (n < 2 ? '' : size <= 4 ? 'grid md:grid-cols-2 gap-3' : size === 9 ? 'grid grid-cols-2 lg:grid-cols-3 gap-2' : size === 16 ? 'grid grid-cols-2 lg:grid-cols-4 gap-2' : 'grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-2');

const MOVES: [string, string, React.ElementType][] = [['left', 'Mover para a esquerda', ArrowLeft], ['up', 'Mover para cima', ArrowUp], ['down', 'Mover para baixo', ArrowDown], ['right', 'Mover para a direita', ArrowRight], ['in', 'Aproximar', ZoomIn], ['out', 'Afastar', ZoomOut]];
/** Só anda enquanto o botão está pressionado. Soltar, sair da tela, perder foco, rede ou permissão para o motor. */
export function PtzPad({ device }: { device: string }) {
  const { tenant } = useTenant(), [lease, setLease] = useState(''), [error, setError] = useState(''), held = useRef(''), loop = useRef<ReturnType<typeof setTimeout>>(undefined), current = useRef('');
  const step = useCallback(async (move: string) => { const p = await api<{ url: string; token: string }>('/api/totem/ptz-ticket', { tenant: tenant.id, device, lease: current.current, move }); if (move !== 'stop' && held.current !== move) return; const r = await fetch(p.url, { method: 'POST', headers: { Authorization: 'Bearer ' + p.token }, cache: 'no-store', credentials: 'omit' }); if (!r.ok) throw new Error(({ 409: 'Comando antigo descartado.', 501: 'Movimento desligado neste gateway.' } as Row)[r.status] || 'A câmera não confirmou o movimento.'); }, [tenant.id, device]);
  const stop = useCallback(() => { if (!held.current) return; held.current = ''; clearTimeout(loop.current); void step('stop').catch(() => setError('Parada sem confirmação. O gateway para sozinho em menos de 2 segundos.')); }, [step]);
  const release = useCallback(() => { stop(); const l = current.current; current.current = ''; setLease(''); if (l) void rpc('ptz_control', { p_tenant: tenant.id, p_device: device, p_action: 'release', p_lease: l }).catch(() => {}); }, [stop, tenant.id, device]);
  useEffect(() => { const hide = () => { if (document.visibilityState !== 'visible') release(); }; addEventListener('blur', stop); addEventListener('offline', stop); addEventListener('pagehide', release); document.addEventListener('visibilitychange', hide); return () => { removeEventListener('blur', stop); removeEventListener('offline', stop); removeEventListener('pagehide', release); document.removeEventListener('visibilitychange', hide); release(); }; }, [stop, release]);
  const acquire = async () => { setError(''); try { const r = await rpc<Row>('ptz_control', { p_tenant: tenant.id, p_device: device, p_action: 'acquire' }); current.current = r.lease; setLease(r.lease); } catch (e) { setError(friendly(e)); } };
  const press = (move: string) => { if (held.current) return; setError(''); held.current = move; const go = async () => { if (held.current !== move) return; try { await step(move); if (held.current === move) loop.current = setTimeout(go, 700); } catch (e) { held.current = ''; setError(friendly(e)); if (/Concessão/.test(friendly(e))) { current.current = ''; setLease(''); } } }; void go(); };
  return <div className="space-y-2">{!lease ? <Button variant="secondary" onClick={acquire}>Assumir movimento</Button> : <div className="flex flex-wrap gap-1" role="group" aria-label="Movimento da câmera">{MOVES.map(([m, l, I]) => <Button key={m} variant="secondary" className="px-3 touch-none select-none" aria-label={l} title={l} onPointerDown={() => press(m)} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onKeyDown={(e) => { if ([' ', 'Enter'].includes(e.key) && !e.repeat) { e.preventDefault(); press(m); } }} onKeyUp={stop} onBlur={stop}><I className="w-4 h-4" aria-hidden /></Button>)}<Button variant="ghost" onClick={release}>Liberar</Button></div>}{error && <Alert tone="warning">{error}</Alert>}</div>;
}
