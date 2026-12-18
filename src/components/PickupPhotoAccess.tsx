import React, { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { api } from '../lib/api';
import { DEMO } from '../demo/mode';
import { Alert, Button, Field, Input, Modal, Select, useAction } from './ui';
import { useSensitive } from './Reauth';

const CATEGORY: Record<string, string> = { contestacao_retirada: 'Contestação da retirada', apuracao_ocorrencia: 'Apuração de ocorrência',
  pedido_do_titular: 'Pedido da pessoa fotografada', ordem_de_autoridade: 'Ordem de autoridade' };

/**
 * Síndico: "Consultar foto da retirada" de UMA retirada, com motivo. A imagem vem da API (no-store), fica visível só
 * enquanto a janela está em foco e é descartada ao fechar, perder o foco, sair ou trocar de condomínio.
 */
export function PickupPhotoAccess({ tenantId, packageId }: { tenantId: string; packageId: string }) {
  const [st, setSt] = useState<{ status: string; can_view: boolean; expires_at?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('');
  const [reason, setReason] = useState('');
  const [caseRef, setCaseRef] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const { busy, run } = useAction();
  const { guard, dialog } = useSensitive('A foto da retirada é um dado pessoal. Confirme sua identidade para consultar.');

  useEffect(() => {
    if (DEMO) return;
    api('/api/receipts/photo-status', { tenantId, packageId }).then(setSt).catch(() => setSt(null));
  }, [tenantId, packageId]);
  const close = () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); urlRef.current = null; setUrl(null); setOpen(false); };
  useEffect(() => {
    if (!url) return;
    const hide = () => close();
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', hide);
    const { data: sub } = supabase.auth.onAuthStateChange((e) => { if (e === 'SIGNED_OUT') close(); });
    return () => { window.removeEventListener('blur', hide); document.removeEventListener('visibilitychange', hide); sub.subscription.unsubscribe(); };
  }, [url]);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, [tenantId]);

  if (!st || st.status === 'sem_registro') return null;
  if (!st.can_view) {
    const label = st.status === 'sem_foto' ? 'Retirada feita sem foto (escolha de quem retirou).'
      : st.status === 'expirada' || st.status === 'excluida' ? 'A foto desta retirada já passou do prazo de guarda e foi excluída.'
      : st.status === 'falha' || st.status === 'aguardando_envio' ? 'Retirada confirmada. Foto indisponível.' : null;
    return label ? <p className="text-xs text-muted">{label}</p> : null;
  }

  const view = guard(async () => {
    setError(null);
    const { data } = await supabase.auth.getSession();
    const r = await fetch('/api/receipts/photo-view', { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}) },
      body: JSON.stringify({ tenantId, packageId, category, reason, caseRef }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Foto indisponível.'); }
    const blob = await r.blob();
    urlRef.current = URL.createObjectURL(blob);
    setUrl(urlRef.current);
  });

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Camera className="w-4 h-4" /> Consultar foto da retirada</Button>
      {open && (
        <Modal title="Foto da retirada" onClose={close}>
          {url ? (
            <div className="space-y-2" data-sensitive="true">
              <img src={url} alt="Foto de quem retirou a encomenda" className="max-h-[60vh] w-full object-contain rounded-lg" draggable={false} onContextMenu={(e) => e.preventDefault()} />
              <p className="text-xs text-muted">Consulta registrada. A imagem some ao fechar ou sair desta tela. Prazo de guarda até {st.expires_at ? new Date(st.expires_at).toLocaleDateString('pt-BR') : '—'}.</p>
              <Button variant="secondary" onClick={close}>Fechar</Button>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => { try { await view(); } catch (x: any) { setError(x.message); } }); }}>
              <p className="text-sm">Use só para apurar uma contestação ou ocorrência desta entrega. A consulta fica registrada com seu nome, horário e motivo.</p>
              <Field label="Motivo"><Select value={category} onChange={(e) => setCategory(e.target.value)} required>
                <option value="">Escolha…</option>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <Field label="Descrição" hint="10 a 500 caracteres."><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={10} /></Field>
              <Field label="Referência do caso (opcional)"><Input value={caseRef} onChange={(e) => setCaseRef(e.target.value)} maxLength={80} /></Field>
              {error && <Alert tone="danger">{error}</Alert>}
              <Button type="submit" loading={busy} disabled={!category || reason.trim().length < 10}>Consultar</Button>
            </form>
          )}
        </Modal>
      )}
      {dialog}
    </>
  );
}
