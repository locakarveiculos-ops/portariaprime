import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, CircleAlert, CircleCheck, Clock3 } from 'lucide-react';
import { rpc } from '../lib/api';
import { useRefreshWhileVisible, useTenant } from '../lib/tenant';
import { Button } from './ui';

/** Situação comprovada do aviso logo após receber ou entregar. Só leitura: nunca cria nem reenvia. O registro já está salvo. */
interface Channel { channel: 'whatsapp' | 'email' | 'push'; fila: number; enviado: number; confirmado: number; falha: number; sem_retorno: number; desligado: number; next_at: string | null }
interface Item { id: string; release_at: string | null; app: number; channels: Channel[] }
export interface NoticeView { as_of: string; items: Item[] }
type Tone = 'ok' | 'wait' | 'bad';
export interface NoticeLine { key: string; label: string; text: string; tone: Tone }

const NAME = { whatsapp: 'WhatsApp', email: 'E-mail', push: 'Notificação no celular' } as const;
const FIX = { whatsapp: 'Confira o telefone no cadastro ou o canal em Integrações.', email: 'Confira o e-mail no cadastro.', push: 'O morador precisa ativar as notificações no aparelho.' } as const;
const STATES = ['fila', 'enviado', 'confirmado', 'falha', 'sem_retorno', 'desligado'] as const;

/** Uma linha por canal, com o que há de prova. Aceito pelo provedor não é entregue; sem retorno não é falha nem sucesso. */
export function noticeLines(view: NoticeView, hour: (iso: string) => string): NoticeLine[] {
  const now = Date.parse(view.as_of), out: NoticeLine[] = [];
  const later = view.items.map((i) => i.release_at).filter((x): x is string => !!x && Date.parse(x) > now).sort()[0];
  const people = view.items.reduce((n, i) => n + i.app, 0);
  if (people) out.push({ key: 'app', label: 'Central do aplicativo', tone: later ? 'wait' : 'ok', text: later ? `Aparece para o morador a partir de ${hour(later)}.` : 'Registrada no aplicativo do morador.' });
  for (const name of ['whatsapp', 'email', 'push'] as const) {
    const all = view.items.flatMap((i) => i.channels).filter((c) => c.channel === name);
    if (!all.length) continue;
    const n = Object.fromEntries(STATES.map((s) => [s, all.reduce((t, c) => t + c[s], 0)])) as Record<(typeof STATES)[number], number>;
    const next = all.map((c) => c.next_at).filter((x): x is string => !!x && Date.parse(x) > now).sort()[0];
    const parts = [n.confirmado && `${n.confirmado} com entrega confirmada`, n.enviado && `${n.enviado} ${n.enviado === 1 ? 'enviado' : 'enviados'}, sem confirmação de entrega`,
      n.fila && `${n.fila} na fila de envio${next ? `, a partir de ${hour(next)}` : ''}`, n.sem_retorno && `${n.sem_retorno} sem confirmação do provedor`,
      n.falha && `${n.falha} com falha`, n.desligado && `${n.desligado} não ${n.desligado === 1 ? 'enviado' : 'enviados'}: canal desligado ou não autorizado`].filter(Boolean) as string[];
    const bad = n.falha + n.sem_retorno + n.desligado > 0;
    out.push({ key: name, label: NAME[name], tone: bad ? 'bad' : n.fila || n.enviado ? 'wait' : 'ok', text: `${parts.join('; ')}.${bad ? ` ${FIX[name]}` : ''}` });
  }
  return out;
}

/** Uma frase com o que está comprovado agora, para depois de uma ação que fecha a tela. Falha de consulta não vira promessa. */
export async function noticeNow(tenant: string, id: string, tz: string): Promise<string> {
  const v = await rpc<NoticeView>('package_notice_status', { p_tenant: tenant, p_packages: [id], p_event: 'package_received' }).catch(() => null);
  if (!v?.items?.length) return 'A situação do aviso ainda não foi conferida.';
  const lines = noticeLines(v, (iso) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }));
  return lines.length ? `Aviso: ${lines.map((l) => `${l.label}: ${l.text}`).join(' ')}` : 'Nenhum aviso criado: confira o contato da unidade.';
}

const ICON = { ok: CircleCheck, wait: Clock3, bad: CircleAlert }, COLOR = { ok: 'text-success', wait: 'text-muted', bad: 'text-warning' };

export function NoticeStatus({ packages, event = 'package_received' }: { packages: string[]; event?: 'package_received' | 'package_picked_up' }) {
  const t = useTenant(), key = packages.slice(-100).join(','), [view, setView] = useState<NoticeView | null>(null), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), gen = useRef(0);
  const load = useCallback(async () => {
    if (!key) return;
    const g = ++gen.current; setBusy(true);
    try { const v = await rpc<NoticeView>('package_notice_status', { p_tenant: t.tenant.id, p_packages: key.split(','), p_event: event }); if (g === gen.current) { setView(v?.items ? v : null); setFailed(!v?.items?.length); } }
    catch { if (g === gen.current) { setView(null); setFailed(true); } }
    finally { if (g === gen.current) setBusy(false); }
  }, [t.tenant.id, key, event]);
  useEffect(() => { void load(); return () => { gen.current++; }; }, [load]);
  useRefreshWhileVisible(load, 30000);
  if (!key) return null;
  const hour = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: t.tenant.timezone, hour: '2-digit', minute: '2-digit' }), lines = view && !failed ? noticeLines(view, hour) : [];
  return (
    <section aria-label="Situação do aviso" className="rounded-xl border border-line p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold flex items-center gap-2"><BellRing className="w-4 h-4" aria-hidden /> Aviso ao morador</h3>
        <Button type="button" variant="ghost" loading={busy} onClick={() => void load()}>Conferir agora</Button></div>
      <div role="status" aria-live="polite">
        {failed ? <p>Não foi possível conferir a situação do aviso. O registro da encomenda está salvo.</p>
          : !view ? <p className="text-muted">Conferindo a situação do aviso…</p>
          : !lines.length ? <p>{event === 'package_received' ? 'Nenhum aviso criado: a unidade não tem morador com aplicativo nem contato ligado. Confira o cadastro ou avise pelo interfone.' : 'Nenhum aviso criado para esta retirada.'}</p>
          : <ul className="space-y-1">{lines.map((l) => { const Icon = ICON[l.tone]; return <li key={l.key} data-channel={l.key} className="flex gap-2"><Icon className={`w-4 h-4 mt-0.5 shrink-0 ${COLOR[l.tone]}`} aria-hidden /><span><strong>{l.label}:</strong> {l.text}</span></li>; })}</ul>}
      </div>
    </section>
  );
}
