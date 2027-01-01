import React, { useEffect, useRef, useState } from 'react';
import { VideoOff } from 'lucide-react';
import { Badge, Button, Card, Alert, Select } from '../../../components/ui';
import { EmptyState, NoResults, Panel, SearchBox } from '../../../components/desk';
import { stay } from '../portaria/visit';
import { api, friendly } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { useBoardData } from './useBoardData';
import { PtzPad, useWall, wallClass, WallSize } from '../../../ops/wall';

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
  updated_at?: string;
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

function Player({ device, close, ptz, detail }: { device: Source; close: () => void; ptz?: boolean; detail?: boolean }) {
  const { tenant } = useTenant();
  const ref = useRef<HTMLVideoElement>(null);
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState('50% 50%');
  const [size, setSize] = useState('');
  const [attempt, retry] = useState(0);
  const [full, setFull] = useState(false);
  // Entrou outro canal no mosaico: volta ao subfluxo.
  useEffect(() => { if (!detail) setFull(false); }, [detail]);
  const [error, setError] = useState(''),
    [live, setLive] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    let disposed = false,
      stop = () => {};
    let timer: ReturnType<typeof setTimeout>;
    const terminate = () => {
      if (disposed) return;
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
        const lib = await import('hls.js').catch(() => null);
        if (!lib) return fail('O reprodutor de vídeo não carregou. Confira a conexão ou atualize o aplicativo.');
        const Hls = lib.default;
        if (!Hls.isSupported()) return fail('Este navegador não oferece reprodução protegida por HLS.');
        const issue = () => api<Ticket>('/api/totem/media-ticket', { tenant: tenant.id, device: device.id, ...(full ? { detail: true } : {}) });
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
  }, [device.id, tenant.id, attempt, full]);
  return (
    <Card className="space-y-2">
      <div className="flex gap-2 items-center justify-between">
        <span className="min-w-0"><strong className="block break-words">{device.name}</strong><span className="text-xs text-muted">{device.gateway}</span></span>
        <Button variant="ghost" onClick={close}>
          Fechar
        </Button>
      </div>
      {error ? (
        <>
          <Alert tone="danger">{full ? 'A imagem em detalhe não abriu. Volte à qualidade do mosaico.' : error}</Alert>
          <Button
            variant="secondary"
            onClick={() => {
              setFull(false);
              setError('');
              setSize('');
              retry((n) => n + 1);
            }}
          >
            Reconectar
          </Button>
        </>
      ) : (
        <>
          <div className="aspect-video rounded-xl overflow-hidden bg-black">
            <video
              style={{
                transform: 'scale(' + zoom + ')',
                transformOrigin: focus,
                cursor: zoom > 1 ? 'crosshair' : 'auto',
              }}
              onPointerMove={(e) => {
                if (zoom > 1) {
                  const r = e.currentTarget.parentElement!.getBoundingClientRect();
                  setFocus(
                    ((e.clientX - r.left) * 100) / r.width +
                      '% ' +
                      ((e.clientY - r.top) * 100) / r.height +
                      '%',
                  );
                }
              }}
              onResize={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth) setSize(v.videoWidth + ' × ' + v.videoHeight);
              }}
              onStalled={() => setLive(false)}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                setLive(!v.paused && v.readyState >= 2 && v.videoWidth > 0);
              }}
              ref={ref}
              className="aspect-video rounded-xl w-full bg-black"
              muted
              autoPlay
              playsInline
              controls={zoom === 1}
              disablePictureInPicture
              onPlaying={(e) => setLive(e.currentTarget.videoWidth > 0)}
              onPause={() => setLive(false)}
              onWaiting={() => setLive(false)}
              aria-label={device.name}
            />
          </div>
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <div className="flex flex-wrap gap-2 items-center">
              <Badge tone={live ? 'success' : 'neutral'}>
                {live ? 'Em reprodução' : 'Aguardando reprodução'}
              </Badge>
              {size && <span className="text-xs text-muted">{size}</span>}
            </div>
            <Button
              variant="ghost"
              disabled={!size}
              onClick={() => {
                setFocus('50% 50%');
                setZoom((z) => (z === 1 ? 2 : z === 2 ? 3 : 1));
              }}
            >
              Zoom digital {zoom}×
            </Button>
          </div>
          {detail && (
            <Button variant="ghost" onClick={() => { setSize(''); setFull((x) => !x); }}>
              {full ? 'Voltar à qualidade do mosaico' : 'Ver em detalhe'}
            </Button>
          )}
          {ptz && <PtzPad device={device.id} />}
        </>
      )}
    </Card>
  );
}

export function Cameras() {
  const { data, load, fallback } = useBoardData<Source[]>('prime_cameras');
  const [query, search] = useState('');
  const [group, filter] = useState('');
  const [onlyReady, restrict] = useState(false);
  const [selected, choose] = useState<string[]>([]);
  const wall = useWall();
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
  const gateways = [...new Set(data.map((d) => d.gateway).filter(Boolean))];
  const match = (s: string) =>
    s
      .toLocaleLowerCase('pt-BR')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  const rows = data.filter(
    (d) =>
      (!group || group === d.gateway) &&
      (!onlyReady || d.ready) &&
      match([d.name, d.gateway, d.vendor, d.model, d.driver].join(' ')).includes(match(query.trim())),
  );
  const open = rows.filter((d) => d.ready).slice(0, wall.size).reduce<Source[]>((l, d) => (wall.fits([...l, d].map((x) => x.id)) ? [...l, d] : l), []);
  const close = (id: string) => choose((s) => s.filter((i) => i !== id));
  return (
    <>
      <section className="dk-panel">
        <div className="dk-bar">
          <div className="min-w-0">
            <h2>Monitoramento ao vivo</h2>
            <p className="text-sm text-muted" aria-live="polite">
              {rows.length} de {data.length} canais · {selected.length} de {wall.size} no mosaico
            </p>
          </div>
          <div className="flex gap-2 flex-wrap">
            <Button variant="ghost" onClick={load}>
              Atualizar
            </Button>
            {selected.length > 0 ? (
              <Button variant="secondary" onClick={() => choose([])}>
                Fechar todos
              </Button>
            ) : (
              <Button disabled={!open.length} onClick={() => choose(open.map((d) => d.id))}>
                Abrir mosaico
              </Button>
            )}
          </div>
        </div>
        <div className="dk-pad space-y-3">
          <WallSize wall={wall} selected={selected} trim={(n) => choose((s) => s.slice(0, n))} />
          <div className="flex flex-wrap gap-3 items-center">
            <SearchBox label="Buscar câmera ou DVR" placeholder="Canal, câmera, DVR ou fabricante" value={query} onChange={search} />
            {gateways.length > 1 && (
              <Select className="flex-1 min-w-32" aria-label="Filtrar gateway" value={group} onChange={(e) => filter(e.target.value)}>
                <option value="">Todos os gateways</option>
                {gateways.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            )}
            <label className="text-sm flex gap-2 items-center min-h-11">
              <input type="checkbox" checked={onlyReady} onChange={(e) => restrict(e.target.checked)} />
              Só canais liberados
            </label>
          </div>
        </div>
      </section>
      {selected.length > 0 && (
        <div className={wallClass(selected.length, wall.size)}>
          {data
            .filter((d) => d.ready && selected.includes(d.id))
            .map((d) => (
              <Player key={d.id} device={d} close={() => close(d.id)} ptz={wall.devices.find((x) => x.id === d.id)?.functions?.ptz === 'tested_field'} detail={selected.length === 1 && !!wall.devices.find((x) => x.id === d.id)?.detail} />
            ))}
        </div>
      )}
      <Panel title="Canais" count={rows.length === data.length ? data.length : `${rows.length} de ${data.length}`}>
        {data.length === 0 ? (
          <EmptyState icon={VideoOff} title="Nenhuma fonte cadastrada" text="Pareie o gateway, configure as câmeras no agente e valide cada canal antes de transmitir." />
        ) : rows.length === 0 ? (
          <NoResults text="Nenhum canal corresponde aos filtros." onClear={() => { search(''); filter(''); restrict(false); }} />
        ) : (
          <ul className="dk-rows">{rows.map((d) => {
            const recent = d.state === 'online' && (!d.updated_at || Date.now() - Date.parse(d.updated_at) < 120000);
            return (
              <li key={d.id} className="dk-item">
                <div>
                  <h3>{d.name}</h3>
                  <span className="dk-tags">
                    <Badge tone={d.ready ? 'success' : 'warning'}>{labels[d.homologation] || 'Pendente'}</Badge>
                    <Badge tone={recent ? 'neutral' : 'danger'}>{recent ? 'RTSP detectado' : 'Sem resposta recente'}</Badge>
                  </span>
                </div>
                <div className="dk-lines">
                  <p>{d.gateway}{d.updated_at ? ` · última comunicação ${stay(d.updated_at)}` : ''}</p>
                  {!d.ready && (
                    <p>
                      {d.homologation === 'tested_field'
                        ? 'Verifique o gateway, o canal e a última comunicação.'
                        : 'A imagem depende dos testes de bancada e de campo deste canal.'}
                    </p>
                  )}
                  <details>
                    <summary className="cursor-pointer min-h-11 content-center">Dados técnicos</summary>
                    <p>{[d.vendor, d.model, d.firmware, d.driver].filter(Boolean).join(' · ') || 'Não informados pelo gateway.'}</p>
                  </details>
                </div>
                <div className="dk-end">
                  {d.ready && (
                    <Button
                      variant="secondary"
                      disabled={!selected.includes(d.id) && !wall.fits([...selected, d.id])}
                      onClick={() => (selected.includes(d.id) ? close(d.id) : choose((s) => [...s, d.id]))}
                    >
                      {selected.includes(d.id) ? 'Fechar vídeo' : 'Visualizar'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}</ul>
        )}
      </Panel>
    </>
  );
}
