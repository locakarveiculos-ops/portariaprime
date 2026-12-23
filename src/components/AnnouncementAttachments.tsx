import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePortalHost } from './portal-host';
import { Download, FileSpreadsheet, FileText, Film, Image as ImageIcon, Presentation } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { KIND_LABEL, sizeText, type FileKind } from '../lib/announcement-files';
import { isKioskApp } from '../lib/kiosk-shift';
import { Alert, Button, Modal } from './ui';

export interface Attachment { path: string; name: string; kind: FileKind; mime: string; size: number }
const ICON: Record<FileKind, React.ComponentType<{ className?: string }>> = {
  pdf: FileText, image: ImageIcon, doc: FileText, sheet: FileSpreadsheet, slides: Presentation, text: FileText, video: Film,
};

/** URL temporária (5 min), gerada só no toque: o link não fica parado na tela nem no histórico. */
async function link(path: string, download?: string) {
  const { data, error } = await supabase.storage.from('announcement-files').createSignedUrl(path, 300, download ? { download } : undefined);
  if (error || !data) throw new Error('Arquivo indisponível ou sem permissão.');
  return data.signedUrl;
}

/**
 * Lista de anexos do comunicado. Imagem e PDF abrem dentro do app (no quiosque, o PDF vai para o visualizador
 * interno do próprio quiosque, sem outra aba). Word, Excel, PowerPoint e texto: baixar no aparelho (fora do quiosque).
 */
export function AnnouncementAttachments({ files }: { files: Attachment[] }) {
  const area = usePortalHost();
  const [view, setView] = useState<{ file: Attachment; url: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  if (!files?.length) return null;
  // Dentro do pop-up de comunicado (<dialog> aberto com showModal, que fica na camada do topo e deixa o resto da página
  // inerte), o visualizador precisa nascer dentro do próprio <dialog>; no body ele ficaria por baixo e sem toque.
  const target = (host.current?.closest('dialog[open]') as HTMLElement | null) || area;
  const kiosk = isKioskApp();
  const open = async (f: Attachment) => {
    setBusy(f.path); setError(null);
    try {
      if (f.kind === 'image' || f.kind === 'video' || (f.kind === 'pdf' && !kiosk)) setView({ file: f, url: await link(f.path) });
      // Quiosque: o WebView não desenha PDF em janela; o próprio app do quiosque recebe o download e mostra as páginas.
      else if (f.kind === 'pdf') { const a = document.createElement('a'); a.href = await link(f.path); a.click(); }
      else {
        if (kiosk) throw new Error('Este tipo de arquivo não abre no totem. Abra pelo app no seu celular.');
        // Download no mesmo toque (sem nova aba); o nome original vem do servidor.
        const a = document.createElement('a'); a.href = await link(f.path, f.name); a.rel = 'noopener'; a.click();
      }
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };
  return (
    <div ref={host} className="space-y-2">
      <ul className="space-y-2" aria-label="Anexos do comunicado">
        {files.map((f) => { const I = ICON[f.kind] || FileText; const inline = f.kind === 'image' || f.kind === 'pdf' || f.kind === 'video'; return (
          <li key={f.path}>
            <button type="button" onClick={() => open(f)} disabled={busy === f.path} aria-label={`${inline ? 'Abrir' : 'Baixar'} anexo: ${f.name}`}
              className="w-full min-h-14 flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-left hover:bg-surface-2 disabled:opacity-60">
              <I className="w-6 h-6 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{f.name}</span>
                <span className="block text-xs text-muted">{KIND_LABEL[f.kind] || 'Arquivo'} · {sizeText(f.size)}</span></span>
              <span className="text-xs font-semibold shrink-0 inline-flex items-center gap-1">{busy === f.path ? 'Abrindo…' : f.kind === 'video' ? 'Assistir' : inline ? 'Abrir' : <><Download className="w-4 h-4" aria-hidden />Baixar</>}</span>
            </button>
          </li>); })}
      </ul>
      {error && <Alert tone="warning">{error}</Alert>}
      {view && createPortal(
        <Modal title={view.file.name} wide onClose={() => setView(null)} footer={<>
          {!kiosk && <Button type="button" variant="secondary" onClick={async () => { try { const a = document.createElement('a'); a.href = await link(view.file.path, view.file.name); a.click(); } catch (e: any) { setError(e.message); } }}>
            <Download className="w-4 h-4" aria-hidden /> Baixar</Button>}
          <Button type="button" onClick={() => setView(null)}>Voltar ao comunicado</Button></>}>
          {view.file.kind === 'video'
            ? <video src={view.url} controls playsInline preload="metadata" className="block w-full max-h-[70dvh] rounded-lg bg-black" aria-label={view.file.name} />
            : view.file.kind === 'image'
            ? <img src={view.url} alt={view.file.name} className="block w-full max-h-[70dvh] object-contain" />
            : <iframe src={view.url} title={view.file.name} className="w-full h-[70dvh] rounded-lg border border-line bg-white" />}
        </Modal>, target)}
    </div>
  );
}
