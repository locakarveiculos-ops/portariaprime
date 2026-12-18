import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Camera, CameraOff } from 'lucide-react';
import { Button } from './ui';

export interface PickupPhotoCameraHandle {
  /** Captura UM quadro recente (≤ 960 px, JPEG sem metadados) e desliga a câmera. null = sem quadro válido. */
  capture: () => Promise<Blob | null>;
  stop: () => void;
}

/**
 * Câmera frontal da foto na retirada. Só abre depois do toque em "Continuar com foto". Sem áudio; nunca troca para a
 * câmera traseira; desliga ao ocultar a aba, bloquear o aparelho, desmontar ou em erro, e não reabre sozinha.
 * Prévia pequena só para enquadrar; nada é gravado no aparelho.
 */
export const PickupPhotoCamera = forwardRef<PickupPhotoCameraHandle, { onUnavailable: (why: string) => void }>(function PickupPhotoCamera({ onUnavailable }, ref) {
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const [state, setState] = useState<'abrindo' | 'ligada' | 'desligada'>('abrindo');

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) { video.current.pause(); video.current.srcObject = null; }
    setState('desligada');
  }, []);

  useEffect(() => {
    alive.current = true;
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'user' }, width: { ideal: 960 }, height: { ideal: 720 } } });
        // Pedido que volta depois de cancelar/sair: desliga sem usar.
        if (!alive.current) { s.getTracks().forEach((t) => t.stop()); return; }
        const facing = s.getVideoTracks()[0]?.getSettings().facingMode;
        if (facing === 'environment') { s.getTracks().forEach((t) => t.stop()); onUnavailable('Sem câmera voltada para quem retira.'); return; }
        stream.current = s;
        if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}); }
        setState('ligada');
      } catch {
        if (alive.current) onUnavailable('Câmera indisponível.');
      }
    })();
    const hide = () => { if (document.visibilityState === 'hidden') { stop(); if (alive.current) onUnavailable('A câmera foi desligada ao sair da tela.'); } };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [onUnavailable, stop]);

  useImperativeHandle(ref, () => ({
    stop,
    async capture() {
      const v = video.current;
      if (!v || !stream.current || v.readyState < 2 || !v.videoWidth || v.paused) { stop(); return null; }
      const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) { stop(); return null; }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      stop();   // um único quadro: a câmera desliga logo depois
      // Quadro preto/branco/uniforme não é salvo.
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let min = 255, max = 0;
      for (let i = 0; i < d.length; i += 4 * 97) { const y = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10; if (y < min) min = y; if (y > max) max = y; }
      const blob = max - min < 12 ? null : await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.8));
      ctx.clearRect(0, 0, canvas.width, canvas.height); canvas.width = 0; canvas.height = 0;
      return blob;
    },
  }), [stop]);

  return (
    <div className="flex items-center gap-3 rounded-xl border border-line p-2" data-sensitive="true">
      <video ref={video} muted playsInline aria-label="Prévia da câmera para enquadrar quem retira" className="h-24 w-24 rounded-lg object-cover bg-black -scale-x-100" />
      <div className="text-sm space-y-1">
        <p className="font-semibold flex items-center gap-1">{state === 'ligada' ? <><Camera className="w-4 h-4 text-danger" aria-hidden /> Câmera ligada</> : state === 'abrindo' ? 'Abrindo a câmera…' : <><CameraOff className="w-4 h-4" aria-hidden /> Câmera desligada</>}</p>
        <p className="text-xs text-muted">Aparelho voltado só para quem retira, sem outras pessoas no quadro. A foto é feita ao tocar em “Assinar e confirmar com foto”.</p>
      </div>
    </div>
  );
});

export function CameraOffButton({ onClick }: { onClick: () => void }) {
  return <Button type="button" variant="secondary" onClick={onClick}><CameraOff className="w-4 h-4" /> Desligar e continuar sem foto</Button>;
}
