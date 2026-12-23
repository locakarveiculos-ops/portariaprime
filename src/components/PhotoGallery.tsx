import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { rpc } from '../lib/api';
import { reencode, signedUrl, uploadPackageFile } from '../lib/files';
import { CameraCapture } from './CameraCapture';
import { createPortal } from 'react-dom';
import { usePortalHost } from './portal-host';
import { Alert, Button, Modal } from './ui';

/** Amplia a foto já autorizada dentro do aplicativo, inclusive no quiosque sem navegador externo. */
export function ExpandablePhoto({ src, alt, className, zoom = false }: { src: string; alt: string; className: string; zoom?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const host = usePortalHost();
  return <>
    <button type="button" aria-label={`Ampliar: ${alt}`} aria-haspopup="dialog" onClick={() => setOpen(true)} className={`min-w-0 shrink-0 cursor-zoom-in rounded-lg ${zoom ? 'w-full bg-surface-2' : ''}`}>
      <img src={src} alt={alt} className={className} />
      {zoom && <span className="flex min-h-11 items-center justify-center gap-2 text-sm font-medium"><ZoomIn size={18} aria-hidden /> Ampliar etiqueta</span>}
    </button>
    {open && createPortal(<Modal title={alt} onClose={close} wide footer={<Button type="button" onClick={close}>Voltar à conferência</Button>}>
      {zoom ? <LabelZoom src={src} alt={alt} /> : <img src={src} alt={alt} className="block w-full max-h-[70dvh] object-contain" />}
    </Modal>, host)}
  </>;
}

function LabelZoom({ src, alt }: { src: string; alt: string }) {
  const [scale, setScale] = useState(1);
  const [ratio, setRatio] = useState(1);
  const [failed, setFailed] = useState(false);
  if (failed) return <Alert tone="warning">Não foi possível abrir a foto. Volte à conferência e reabra a pendência para tentar novamente.</Alert>;
  return <div className="space-y-3">
    <div role="group" aria-label="Controles de zoom" className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" aria-label="Diminuir zoom" disabled={scale === 1} onClick={() => setScale(s => Math.max(1, s - 1))}><ZoomOut size={20} aria-hidden /></Button>
      <span aria-live="polite" className="min-w-12 text-center tabular-nums">{scale}×</span>
      <Button type="button" variant="secondary" aria-label="Aumentar zoom" disabled={scale === 4} onClick={() => setScale(s => Math.min(4, s + 1))}><ZoomIn size={20} aria-hidden /></Button>
      <Button type="button" variant="ghost" disabled={scale === 1} onClick={() => setScale(1)}>Ajustar à tela</Button>
    </div>
    <p className="text-sm text-muted">Use o zoom e deslize pela foto para ler os detalhes da etiqueta.</p>
    <div role="region" aria-label="Área de zoom da etiqueta" tabIndex={0} className="max-h-[50dvh] overflow-auto overscroll-contain rounded-xl bg-surface-2">
      <img src={src} alt={alt} draggable={false} onLoad={e => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} onError={() => setFailed(true)}
        style={{ width: `min(${scale * 100}%, ${50 * ratio * scale}dvh)` }} className="mx-auto block h-auto max-w-none select-none" />
    </div>
  </div>;
}

export const MAX_PHOTOS = 8;
const MAX_INPUT = 20 * 1024 * 1024;   // arquivo bruto aceito antes de reduzir
const MAX_UPLOAD = 5 * 1024 * 1024;   // limite do bucket privado
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface GalleryPhoto {
  /** sha256 do arquivo original (identifica a mesma foto da etiqueta no servidor). */
  id: string; blob: Blob; sha: string; url: string;
  state: 'ready' | 'uploading' | 'done' | 'error'; error?: string; path?: string;
}

/** Normaliza a foto no aparelho: valida tipo/tamanho, reduz e reencoda em JPEG (sem EXIF).
 *  A orientação EXIF é aplicada pelo navegador ao desenhar no canvas (image-orientation: from-image). */
export async function preparePhoto(b: Blob, { fromCamera = false } = {}): Promise<GalleryPhoto> {
  if (b.type && !TYPES.includes(b.type)) throw new Error('Use foto JPG, PNG ou WebP.');
  if (b.size > MAX_INPUT) throw new Error('Foto muito grande (máx. 20 MB).');
  // Foto da câmera do app já sai do canvas reduzida e em JPEG (sem EXIF): reencodar de novo só atrasaria a próxima.
  const jpg = fromCamera && b.type === 'image/jpeg' ? b : await reencode(b, { max: 1600 });
  if (jpg.size > MAX_UPLOAD) throw new Error('Foto muito detalhada mesmo após reduzir. Tente de novo.');
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer())), (x) => x.toString(16).padStart(2, '0')).join('');
  return { id: crypto.randomUUID(), blob: jpg, sha, url: URL.createObjectURL(jpg), state: 'ready' };
}

/**
 * Envia as fotos ainda não enviadas, na ordem da galeria (posição = índice + 1).
 * Cada foto falha/repete sozinha; vínculo idempotente no servidor (attach_label_photo).
 */
export async function uploadGallery(tenantId: string, packageId: string, photos: GalleryPhoto[], update: (id: string, p: Partial<GalleryPhoto>) => void) {
  let ok = true;
  for (const [i, p] of photos.entries()) {
    if (p.state === 'done') continue;
    update(p.id, { state: 'uploading', error: undefined });
    try {
      const path = p.path || await uploadPackageFile(tenantId, packageId, `label-${i + 1}`, p.blob);
      update(p.id, { path });
      await rpc('attach_label_photo', { p_tenant: tenantId, p_package: packageId, p_path: path });
      update(p.id, { state: 'done' });
    } catch (e: any) {
      ok = false;
      update(p.id, { state: 'error', error: e.message });
    }
  }
  return ok;
}

/** Galeria editável do recebimento (até 8 fotos, ordenável). A primeira é a etiqueta. */
export function PhotoGallery({ photos, onChange, locked, onRetry, label = 'Fotografar' }: {
  photos: GalleryPhoto[]; onChange: (p: GalleryPhoto[]) => void; locked?: boolean; onRetry?: () => void; label?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const add = async (b: Blob) => {
    setError(null);
    if (photos.length >= MAX_PHOTOS) return setError(`Limite de ${MAX_PHOTOS} fotos por encomenda.`);
    try { onChange([...photos, await preparePhoto(b)]); } catch (e: any) { setError(e.message); }
  };
  const move = (i: number, d: -1 | 1) => { const n = [...photos]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };
  const remove = (i: number) => { URL.revokeObjectURL(photos[i].url); onChange(photos.filter((_, k) => k !== i)); };
  const failed = photos.some((p) => p.state === 'error');
  return (
    <div className="space-y-2">
      {photos.length > 0 && (
        <ol className="grid grid-cols-2 sm:grid-cols-3 gap-2" aria-label="Fotos do recebimento">
          {photos.map((p, i) => (
            <li key={p.id} className="relative rounded-xl overflow-hidden bg-surface-2">
              <img src={p.url} alt={i === 0 ? 'Foto da etiqueta' : `Foto ${i + 1} do volume`} className={`w-full ${i === 0 ? 'max-h-72' : 'h-28'} object-contain`} />
              <span className="absolute top-1 left-1 text-[11px] px-1.5 rounded bg-surface">{i === 0 ? 'Etiqueta' : i + 1}</span>
              {p.state === 'uploading' && <span className="absolute bottom-1 left-1 text-[11px] px-1.5 rounded bg-surface">Enviando…</span>}
              {p.state === 'done' && <span className="absolute bottom-1 left-1 text-[11px] px-1.5 rounded bg-surface text-success">Enviada</span>}
              {p.state === 'error' && <span className="absolute bottom-1 left-1 right-1 text-[11px] px-1.5 rounded bg-surface text-danger" title={p.error}>Falhou</span>}
              {!locked && (
                <div className="absolute top-1 right-1 flex gap-1">
                  {i > 0 && <button type="button" onClick={() => move(i, -1)} className="p-1.5 rounded-full bg-surface" aria-label={`Mover foto ${i + 1} para antes`}><ChevronLeft className="w-4 h-4" /></button>}
                  {i < photos.length - 1 && <button type="button" onClick={() => move(i, 1)} className="p-1.5 rounded-full bg-surface" aria-label={`Mover foto ${i + 1} para depois`}><ChevronRight className="w-4 h-4" /></button>}
                  <button type="button" onClick={() => remove(i)} className="p-1.5 rounded-full bg-surface" aria-label={i === 0 ? 'Remover foto' : `Remover foto ${i + 1}`}><X className="w-4 h-4" /></button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {!locked && photos.length < MAX_PHOTOS && <CameraCapture onCapture={add} label={photos.length ? `Adicionar foto (${photos.length}/${MAX_PHOTOS})` : label} />}
      {error && <Alert tone="warning">{error}</Alert>}
      {failed && onRetry && <Button type="button" variant="secondary" onClick={onRetry}><RotateCcw className="w-4 h-4" /> Reenviar fotos com falha</Button>}
    </div>
  );
}

/** Fotos do recebimento já registradas (somente leitura). A RLS decide quem vê: equipe ou morador da unidade. */
export function PackagePhotos({ packageId, title = 'Fotos do recebimento', detailed = false }: { packageId: string; title?: string; detailed?: boolean }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [message, setMessage] = useState('Carregando fotos…');
  useEffect(() => {
    let live = true;
    (async () => {
      const { data, error } = await supabase.from('package_attachments').select('object_path, position, created_at')
        .eq('package_id', packageId).eq('kind', 'label_photo').order('position', { ascending: true, nullsFirst: false }).order('created_at');
      if (error) throw error;
      const out = await Promise.all((data || []).map((a) => signedUrl(a.object_path).catch(() => null)));
      if (live) { setUrls(out.filter(Boolean) as string[]); setMessage(out.some(u => !u) ? 'Não foi possível carregar todas as fotos.' : 'Nenhuma foto de recebimento cadastrada.'); }
    })().catch(() => { if (live) { setUrls([]); setMessage('Não foi possível carregar as fotos.'); } });
    return () => { live = false; };
  }, [packageId]);
  if (!urls.length) return detailed ? <p role="status" className="text-sm text-muted">{message}</p> : null;
  return (
    <figure className="space-y-1">
      <figcaption className="text-[11px] text-muted">{title} ({urls.length})</figcaption>
      <div className="grid grid-cols-4 gap-2">
        {urls.map((u, i) => <ExpandablePhoto key={u} src={u} zoom={detailed} alt={`Foto ${i + 1} do recebimento`} className="h-20 w-full object-cover rounded" />)}
      </div>
    </figure>
  );
}
