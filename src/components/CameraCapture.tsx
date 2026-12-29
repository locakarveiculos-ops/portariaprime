import React, { useEffect, useRef, useState } from 'react';
import { Camera, Upload } from 'lucide-react';
import { Alert, Button } from './ui';

/**
 * Captura de foto pela câmera, com alternativa de arquivo quando a permissão
 * é negada ou não há câmera. Devolve Blob JPEG (re-encodado no chamador).
 */
export function CameraCapture({ onCapture, onFiles, label = 'Fotografar', keepOpen = false, multiple = false, maxSide, sticky = false }: {
  /** `at`: instante do toque (performance.now), para medir do toque à foto pronta. */
  onCapture: (b: Blob, at?: number) => void; label?: string;
  /** Arquivos escolhidos no aparelho (sem passar pelo canvas: quem recebe reencoda e tira EXIF). Padrão: onCapture. */
  onFiles?: (b: Blob) => void;
  /** Lote: a câmera continua aberta depois de cada foto; "Concluir" fecha. */
  keepOpen?: boolean;
  /** Lote: "Enviar arquivo" aceita várias fotos de uma vez. */
  multiple?: boolean;
  /** Captura já reduzida (lado maior em px) e em JPEG final: evita reencodar depois (fotos seguidas sem espera). */
  maxSide?: number;
  /** Lote: câmera e "Capturar" presos no topo da área rolável enquanto abertos (fotos em sequência sem rolar). */
  sticky?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<'idle' | 'on' | 'denied'>('idle');
  const [flash, setFlash] = useState(0);
  const stream = useRef<MediaStream | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => stop, []);
  // Liga o stream depois que o <video> foi montado. Antes era um requestAnimationFrame logo após o
  // setState: em aparelho lento o quadro rodava antes da montagem e o vídeo ficava sem imagem
  // ("Capturar" não fazia nada). Encontrado no quiosque Android.
  useEffect(() => {
    const v = video.current;
    if (state !== 'on' || !v || !stream.current) return;
    v.srcObject = stream.current;
    v.play().catch(() => { /* autoplay bloqueado: o usuário toca no vídeo */ });
    // Câmera aberta: traz o botão Capturar para a tela (no celular ficava abaixo do formulário).
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [state]);

  const start = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('sem câmera');
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false });
      setState('on');
    } catch {
      setState('denied');
    }
  };

  const shoot = () => {
    const v = video.current;
    if (!v) return;
    if (!v.videoWidth) { v.play().catch(() => {}); return; }   // câmera ainda sem imagem: tenta de novo em vez de falhar calado
    const at = performance.now();
    setFlash((n) => n + 1);   // retorno imediato do toque
    const scale = maxSide ? Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight)) : 1;
    // Um canvas reaproveitado entre fotos (o lote tira várias seguidas).
    const c = (canvas.current ??= document.createElement('canvas'));
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    c.toBlob((b) => { if (!b) return; if (!keepOpen) { stop(); setState('idle'); } onCapture(b, at); }, 'image/jpeg', maxSide ? 0.85 : 0.9);
  };

  return (
    <div className="space-y-2">
      {state === 'on' ? (
        <div ref={box} className={`space-y-2 ${sticky ? 'sticky top-0 z-10 bg-surface pb-2 -mx-1 px-1' : ''}`}>
          <div className="relative">
            <video ref={video} playsInline muted className={`w-full rounded-xl bg-black aspect-video object-cover ${sticky ? 'max-h-[38vh]' : ''}`} />
            {flash > 0 && <div key={flash} aria-hidden className="pp-flash pointer-events-none absolute inset-0 rounded-xl bg-white" />}
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={shoot} className="flex-1"><Camera className="w-4 h-4" /> Capturar</Button>
            <Button type="button" variant="secondary" onClick={() => { stop(); setState('idle'); }}>{keepOpen ? 'Concluir' : 'Cancelar'}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={start}><Camera className="w-4 h-4" /> {label}</Button>
          <Button type="button" variant="ghost" onClick={() => file.current?.click()}><Upload className="w-4 h-4" /> Enviar arquivo</Button>
        </div>
      )}
      {state === 'denied' && <Alert tone="warning">Câmera indisponível ou sem permissão. Envie um arquivo ou siga sem foto.</Alert>}
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" capture={multiple ? undefined : 'environment'} multiple={multiple} className="hidden"
        onChange={(e) => { for (const f of Array.from(e.target.files || [])) (onFiles || onCapture)(f); e.target.value = ''; }} />
    </div>
  );
}
