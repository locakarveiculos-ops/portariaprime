// Monta a câmera da foto na retirada isolada (Vite dev), com câmera FALSA (canvas animado). Só testes.
import React, { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { PickupPhotoCamera, type PickupPhotoCameraHandle } from '../../../src/components/PickupPhotoCamera';

export function installFakeCamera({ facing = 'user', delayMs = 0, fail = false } = {}) {
  const log = { calls: [] as any[], stopped: 0, live: 0 };
  (navigator.mediaDevices as any).getUserMedia = async (c: any) => {
    log.calls.push(JSON.parse(JSON.stringify(c)));
    if (fail) throw new DOMException('denied', 'NotAllowedError');
    const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
    const ctx = canvas.getContext('2d')!;
    let n = 0;
    const draw = () => { ctx.fillStyle = `hsl(${(n += 7) % 360} 60% 50%)`; ctx.fillRect(0, 0, 1280, 720); ctx.fillStyle = '#fff'; ctx.fillRect(n % 1200, 300, 80, 80); };
    draw(); const timer = setInterval(draw, 40);
    const s = (canvas as any).captureStream(25) as MediaStream;
    for (const t of s.getTracks()) {
      log.live++;
      const orig = t.stop.bind(t);
      t.stop = () => { if (t.readyState !== 'ended') { log.stopped++; log.live--; } clearInterval(timer); orig(); };
      const gs = t.getSettings.bind(t);
      t.getSettings = () => ({ ...gs(), facingMode: facing });
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return s;
  };
  return log;
}

export function mount() {
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const ref = createRef<PickupPhotoCameraHandle>();
  const why: string[] = [];
  flushSync(() => root.render(<PickupPhotoCamera ref={ref} onUnavailable={(w) => why.push(w)} />));
  return { ref, why, unmount: () => { root.unmount(); el.remove(); }, text: () => el.textContent || '' };
}
