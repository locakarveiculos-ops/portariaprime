import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { rpc } from '../../lib/api';
import { signedUrl } from '../../lib/files';
import { supabase } from '../../lib/supabase';
import { useRealtime, useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { dateTime } from '../../lib/format';
import { Alert, Button } from '../../components/ui';
import { AnnouncementAttachments, type Attachment } from '../../components/AnnouncementAttachments';

type Notice = { id: string; title: string; body: string; created_at: string; image_path: string | null; attachments?: Attachment[] };
function Poster({ path }: { path: string }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false); setUrl('');
    signedUrl(path, 300).then(value => { if (live) setUrl(value); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [path, attempt]);
  if (failed) return <div role="status" className="space-y-1 text-sm">Não foi possível carregar a imagem. <Button variant="secondary" onClick={() => setAttempt(n => n + 1)}>Tentar novamente</Button></div>;
  return url ? <img src={url} alt="Imagem enviada pela administração" className="w-full max-h-[48dvh] rounded-xl bg-surface-2 object-contain" onError={() => setFailed(true)} /> : <p role="status" className="text-sm text-muted">Carregando imagem…</p>;
}

export function AnnouncementPopup({ userId, onRead }: { userId: string; onRead: () => Promise<void> }) {
  const t = useTenant();
  const tenant = t.tenant.id;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const version = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const load = useCallback(async () => {
    // QR de retirada aberto: o comunicado espera para não cobrir nem escurecer o código na leitura da portaria.
    if (later || document.querySelector('[data-qr]')) return;
    const v = ++version.current;
    try { const n = await rpc<Notice | null>('resident_pending_announcement', { p_tenant: tenant }); if (v === version.current) setNotice(n); }
    catch { /* Conserva o aviso atual. A reconexão e a consulta periódica recuperam eventos perdidos. */ }
  }, [tenant, later]);
  useRealtime('notifications', tenant, load);
  useRefreshWhileVisible(load, 30000);
  useEffect(() => { void load(); return () => { version.current++; }; }, [load]);
  useEffect(() => {
    const d = dialog.current;
    if (!d || !notice || later) return;
    const prev = document.activeElement;
    d.showModal();
    return () => { d.close(); if (prev instanceof HTMLElement && prev.isConnected) prev.focus(); };
  }, [notice?.id, later]);
  if (!notice || later) return null;
  const confirm = async () => {
    setBusy(true); setError(false);
    try {
      const { error: e } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', notice.id).eq('tenant_id', tenant).eq('user_id', userId).is('read_at', null);
      if (e) throw e;
      ++version.current; setNotice(null); await load(); await onRead();
    } catch { setError(true); } finally { setBusy(false); }
  };
  return <dialog ref={dialog} aria-labelledby="announcement-heading" onCancel={e => { e.preventDefault(); if (!busy) setLater(true); }}
    className="m-auto w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-text shadow-xl backdrop:bg-black/60">
    <div className="flex max-h-[90dvh] flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3 sm:px-6"><Megaphone aria-hidden className="size-5 shrink-0 text-primary" /><div className="min-w-0"><p className="text-sm font-semibold">Comunicado do condomínio</p><p className="truncate text-xs text-muted">{t.branding?.display_name || t.tenant.name}</p></div></header>
      <div className="min-h-0 space-y-3 overflow-y-auto p-4 sm:p-6"><p className="text-xs text-muted">{dateTime(notice.created_at, t.tenant.timezone)}</p><h2 id="announcement-heading" className="break-words text-xl font-semibold">{notice.title}</h2><p className="whitespace-pre-wrap break-words">{notice.body}</p>{notice.image_path && <Poster key={notice.image_path} path={notice.image_path} />}{notice.attachments && notice.attachments.length > 0 && <AnnouncementAttachments files={notice.attachments} />}</div>
      <footer className="shrink-0 border-t border-line p-3 sm:px-6">{error && <Alert tone="danger">Não foi possível confirmar a leitura. Tente novamente.</Alert>}<div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={() => setLater(true)}>Ver depois</Button><Button loading={busy} onClick={confirm}>Marcar como lido</Button></div></footer>
    </div>
  </dialog>;
}
