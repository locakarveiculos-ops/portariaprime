import React, { useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Empty, Alert } from '../../../components/ui';
import { api, friendly } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { useBoardData } from './useBoardData';

type Source = {
  id: string;
  name: string;
  state: string;
  homologation: string;
  vendor?: string;
  model?: string;
  firmware?: string;
  driver: string;
  gateway: string;
  ready: boolean;
};
type Ticket = { url: string; token: string };
const labels: Record<string, string> = {
  candidate: 'Pendente de testes',
  tested_lab: 'Em bancada',
  tested_field: 'Homologada',
  partial: 'Parcial',
  unsupported: 'Incompatível',
  simulated: 'Simulador',
};

function Player({ device, close }: { device: Source; close: () => void }) {
  const { tenant } = useTenant();
  const ref = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(''),
    [live, setLive] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    let disposed = false,
      stop = () => {};
    let timer: ReturnType<typeof setTimeout>;
    const terminate = () => {
      disposed = true;
      clearTimeout(timer);
      stop();
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
    const fail = (message: string) => {
      if (!disposed) {
        setError(message);
        setLive(false);
        terminate();
      }
    };
    async function connect() {
      try {
        const { default: Hls } = await import('hls.js');
        if (!Hls.isSupported()) return fail('Este navegador não oferece reprodução protegida por HLS.');
        const issue = () => api<Ticket>('/api/totem/media-ticket', { tenant: tenant.id, device: device.id });
        let pass = await issue();
        if (disposed) return;
        const origin = new URL(pass.url);
        const base = new URL('.', origin).href;
        if (origin.protocol !== 'https:' || origin.search || origin.username || origin.password)
          throw Error('Fonte inválida.');
        const hls = new Hls({
          enableWorker: false,
          lowLatencyMode: false,
          backBufferLength: 0,
          maxBufferLength: 8,
          xhrSetup(xhr, url) {
            if (disposed || !new URL(url).href.startsWith(base)) throw Error('Fonte inválida.');
            xhr.setRequestHeader('Authorization', 'Bearer ' + pass.token);
          },
        });
        stop = () => hls.destroy();
        const renew = async () => {
          try {
            const fresh = await issue();
            if (disposed) return;
            if (fresh.url !== pass.url) throw Error('Fonte alterada.');
            pass = fresh;
            timer = setTimeout(renew, 40000);
          } catch {
            fail('Autorização encerrada. Confira o acesso e o gateway.');
          }
        };
        timer = setTimeout(renew, 40000);
        hls.on(Hls.Events.ERROR, (_, e) => {
          if (e.fatal) fail('Vídeo indisponível. Verifique a fonte e o servidor de mídia.');
        });
        hls.loadSource(pass.url);
        hls.attachMedia(el);
      } catch (e) {
        fail(friendly(e));
      }
    }
    void connect();
    return terminate;
  }, [device.id, tenant.id]);
  return (
    <Card className="space-y-2">
      <div className="flex gap-2 items-center justify-between">
        <strong>{device.name}</strong>
        <Button variant="ghost" onClick={close}>
          Fechar
        </Button>
      </div>
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : (
        <>
          <video
            ref={ref}
            className="aspect-video rounded-xl w-full bg-black"
            muted
            autoPlay
            playsInline
            controls
            disablePictureInPicture
            onPlaying={() => setLive(true)}
            onPause={() => setLive(false)}
            onWaiting={() => setLive(false)}
            aria-label={device.name}
          />
          <Badge tone={live ? 'success' : 'neutral'}>{live ? 'Em reprodução' : 'Aguardando reprodução'}</Badge>
        </>
      )}
    </Card>
  );
}

export function Cameras() {
  const { data, load, fallback } = useBoardData<Source[]>('prime_cameras');
  const [selected, choose] = useState<string[]>([]);
  useEffect(() => {
    const clear = () => {
      if (document.visibilityState !== 'visible') choose([]);
    };
    document.addEventListener('visibilitychange', clear);
    return () => document.removeEventListener('visibilitychange', clear);
  }, []);
  useEffect(() => {
    choose((ids) => ids.filter((id) => data?.some((d) => d.id === id && d.ready)));
  }, [data]);
  if (!data) return fallback;
  const close = (id: string) => choose((s) => s.filter((i) => i !== id));
  return (
    <>
      <div className="flex gap-2 items-center justify-between">
        <p className="text-sm">
          {data.length} fonte(s) · {selected.length} de 4 selecionadas
        </p>
        <Button variant="secondary" onClick={load}>
          Atualizar
        </Button>
      </div>
      {selected.length > 0 && (
        <div className={selected.length > 1 ? 'grid md:grid-cols-2 gap-3' : ''}>
          {data
            .filter((d) => d.ready && selected.includes(d.id))
            .map((d) => (
              <Player key={d.id} device={d} close={() => close(d.id)} />
            ))}
        </div>
      )}
      {data.length === 0 ? (
        <Empty title="Nenhuma fonte cadastrada">
          Pareie o gateway, configure as câmeras no agente e valide cada canal antes de transmitir.
        </Empty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {data.map((d) => (
            <Card key={d.id} className="space-y-2">
              <h2 className="font-semibold">{d.name}</h2>
              <div className="flex flex-wrap gap-2">
                <Badge tone={d.ready ? 'success' : 'warning'}>{labels[d.homologation] || 'Pendente'}</Badge>
                <Badge>{d.state === 'online' ? 'Detectada pelo agente' : 'Sem sinal recente'}</Badge>
              </div>
              <p className="text-sm text-muted">
                {[d.vendor, d.model, d.firmware, d.driver, d.gateway].filter(Boolean).join(' · ')}
              </p>
              {d.ready ? (
                <Button
                  variant="secondary"
                  disabled={!selected.includes(d.id) && selected.length >= 4}
                  onClick={() => (selected.includes(d.id) ? close(d.id) : choose((s) => [...s, d.id]))}
                >
                  {selected.includes(d.id) ? 'Fechar vídeo' : 'Visualizar'}
                </Button>
              ) : (
                <p className="text-sm text-muted">
                  Vídeo bloqueado até haver uma fonte homologada, gateway conectado e canal de transmissão.
                </p>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
