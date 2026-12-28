import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Select } from '../../../components/ui';
import { api, rpc, friendly } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { dateTime, unitName } from '../../../lib/format';
import { DEMO } from '../../../demo/mode';
import { useActiveUnits } from '../portaria/ConciergeParts';
import { useResident } from '../../resident/ResidentShell';

type Call = {
  id: string;
  unit: string;
  state: string;
  mine: boolean;
  picked: boolean;
  offer?: string;
  answer?: string;
  created_at: string;
  expires_at: string;
};
type Active = { id: string; pc: RTCPeerConnection; stream: MediaStream };
type Unit = { id: string; label: string; block?: string | null };
const states: Record<string, string> = {
  answered: 'Atendida',
  ringing: 'Chamando',
  ended: 'Encerrada',
  declined: 'Recusada',
  missed: 'Não atendida',
};
export function Intercom() {
  return useTenant().isStaff ? <StaffPhone /> : <ResidentPhone />;
}
function StaffPhone() {
  return <Phone units={useActiveUnits() || []} />;
}
function ResidentPhone() {
  return <Phone units={useResident().units} />;
}
function gather(pc: RTCPeerConnection) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = setTimeout(() => finish(!pc.localDescription?.sdp.includes('a=candidate:')), 6000);
    function finish(bad = false) {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      if (bad || !pc.localDescription?.sdp.includes('a=candidate:'))
        reject(Error('Sem conexão de áudio. Verifique a rede e o TURN.'));
      else resolve();
    }
    pc.addEventListener('icegatheringstatechange', check);
    check();
  });
}
function Phone({ units }: { units: Unit[] }) {
  const t = useTenant(),
    tenant = t.tenant.id;
  const [unit, choose] = useState(''),
    [calls, update] = useState<Call[]>([]),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const [live, show] = useState(''),
    [connected, online] = useState(false),
    [muted, mute] = useState(false),
    [play, askPlay] = useState(false),
    [ring, setRing] = useState<{ accepted: number; alternative: string | null } | null>(null);
  const audio = useRef<HTMLAudioElement>(null),
    active = useRef<Active | null>(null),
    epoch = useRef(0);
  const call = useCallback(
    (p_action: string, p_id?: string, p_sdp?: string) =>
      rpc('prime_call', { p_tenant: tenant, p_action, p_id, p_sdp }),
    [tenant],
  );
  const close = useCallback(
    (signal = true) => {
      epoch.current++;
      const session = active.current;
      active.current = null;
      if (session) {
        session.stream.getTracks().forEach((t) => t.stop());
        session.pc.close();
        if (session.id && signal) void call('end', session.id).catch(() => {});
      }
      if (audio.current) audio.current.srcObject = null;
      show('');
      online(false);
      mute(false);
      askPlay(false);
      wait(false);
    },
    [call],
  );
  const tick = useCallback(async () => {
    const version = epoch.current;
    const session = active.current;
    if (session && !session.id) return;
    try {
      const list: Call[] = await call('list');
      if (version !== epoch.current) return;
      update(list);
      if (!session?.id) return;
      const ch = list.find((c) => c.id === session.id);
      if (!ch || !['ringing', 'answered'].includes(ch.state)) {
        close(false);
        return;
      }
      if (ch.answer && !session.pc.remoteDescription) {
        await session.pc.setRemoteDescription({ type: 'answer', sdp: ch.answer });
      }
    } catch (e) {
      if (version === epoch.current) {
        fail(friendly(e));
        update([]);
        close();
      }
    }
  }, [call, close]);
  useEffect(() => {
    let cancelled = false,
      timer: ReturnType<typeof setTimeout>;
    async function loop() {
      if (document.visibilityState === 'visible' || active.current) await tick();
      if (!cancelled) timer = setTimeout(loop, active.current ? 1600 : 4500);
    }
    void loop();
    const hide = () => close();
    window.addEventListener('pagehide', hide);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener('pagehide', hide);
      close();
    };
  }, [close, tick]);
  const begin = async (incoming?: Call) => {
    if (active.current || busy || DEMO) return;
    const version = ++epoch.current;
    wait(true);
    fail('');
    setRing(null);
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection)
        throw Error('Use um navegador compatível e uma conexão HTTPS.');
      // Alguns navegadores retornam NotSupportedError até quando a permissão está bloqueada.
      // Uma consulta indisponível não substitui o pedido nativo iniciado pelo usuário.
      let denied = false;
      try {
        denied = (await navigator.permissions?.query({ name: 'microphone' as PermissionName }))?.state === 'denied';
      } catch { /* Permissions API opcional */ }
      if (epoch.current !== version) return;
      if (denied) throw new DOMException('Microfone bloqueado', 'NotAllowedError');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      if (version !== epoch.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const { iceServers } = await api<{ iceServers: RTCIceServer[] }>('/api/totem/intercom-ice', { tenant });
      if (version !== epoch.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: iceServers.length ? 'relay' : 'all' });
      const current = { id: '', pc, stream };
      active.current = current;
      pc.ontrack = (e) => {
        if (active.current === current && audio.current) {
          audio.current.srcObject = e.streams[0] || new MediaStream([e.track]);
          audio.current.play().catch(() => askPlay(true));
        }
      };
      pc.onconnectionstatechange = () => {
        if (current !== active.current) return;
        online(pc.connectionState === 'connected');
        if (pc.connectionState === 'failed') {
          fail('Falha ao conectar o áudio. Confira o servidor TURN e a rede.');
          close();
        }
      };
      stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream!));
      if (incoming) await pc.setRemoteDescription({ type: 'offer', sdp: incoming.offer });
      await pc.setLocalDescription(incoming ? await pc.createAnswer() : await pc.createOffer());
      await gather(pc);
      if (version !== epoch.current) return;
      const result = await call(incoming ? 'answer' : 'start', incoming?.id || unit, pc.localDescription?.sdp);
      if (version !== epoch.current) {
        void call('end', result.id).catch(() => {});
        return;
      }
      current.id = result.id;
      show(result.id);
      // Aviso aos aparelhos fechados. Aceito pelo provedor não quer dizer que tocou: a alternativa fica na tela.
      if (!incoming && t.isStaff)
        void api<{ accepted: number; alternative: string | null }>('/api/totem/intercom-ring', { tenant, call: result.id })
          .then((r) => { if (version === epoch.current) setRing(r); })
          .catch(() => {});
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (version === epoch.current) {
        close();
        fail(
          (e as Error).name === 'NotAllowedError'
            ? 'Microfone sem permissão. Autorize no navegador para falar.'
            : friendly(e),
        );
      }
    } finally {
      if (version === epoch.current) wait(false);
    }
  };
  const incoming = calls.filter((c) => !c.mine && c.state === 'ringing');
  const finish = async (c: Call, action: string) => {
    try {
      await call(action, c.id);
      await tick();
    } catch (e) {
      fail(friendly(e));
    }
  };
  return (
    <>
      <audio ref={audio} autoPlay />
      {error && <Alert tone="danger">{error}</Alert>}
      {live || busy ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">
            {connected ? 'Em conversa' : busy ? 'Preparando áudio…' : 'Conectando ou aguardando atendimento…'}
          </h2>
          <div className="flex flex-wrap gap-2">
            {play && (
              <Button
                onClick={() =>
                  audio.current
                    ?.play()
                    .then(() => askPlay(false))
                    .catch(() => fail('Verifique o áudio no navegador.'))
                }
              >
                Ouvir chamada
              </Button>
            )}
            {live && (
              <Button
                variant="secondary"
                onClick={() => {
                  active.current?.stream.getAudioTracks().forEach((x) => (x.enabled = muted));
                  mute(!muted);
                }}
              >
                {muted ? 'Ativar microfone' : 'Silenciar'}
              </Button>
            )}
            <Button variant="danger" onClick={() => close()}>
              Encerrar
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {incoming.map((c) => (
            <Card key={c.id} className="space-y-2">
              <h2 className="font-semibold">Chamada de {t.isStaff ? c.unit : 'Portaria'}</h2>
              <div className="flex gap-2">
                <Button onClick={() => begin(c)} disabled={DEMO}>
                  Atender
                </Button>
                <Button variant="secondary" onClick={() => finish(c, 'decline')}>
                  Recusar
                </Button>
              </div>
            </Card>
          ))}
          <Card className="space-y-3">
            <Field label={t.isStaff ? 'Unidade de destino' : 'Minha unidade'}>
              <Select value={unit} onChange={(e) => choose(e.target.value)}>
                <option value="">Selecione</option>
                {units.map((u) => (
                  <option value={u.id} key={u.id}>
                    {unitName(u.block, u.label, t.unitLabels)}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-sm text-muted">
              O microfone só é solicitado ao ligar ou atender. Sem gravação. A chamada toca por até um minuto e a
              conversa dura até cinco minutos.
            </p>
            {DEMO ? (
              <Badge tone="warning">Áudio indisponível na demonstração</Badge>
            ) : (
              <Button disabled={!unit} onClick={() => begin()}>
                {t.isStaff ? 'Ligar para unidade' : 'Ligar para portaria'}
              </Button>
            )}
          </Card>
        </>
      )}
      {ring && t.isStaff && (
        <Alert>
          {ring.accepted ? 'Aviso enviado aos aparelhos da unidade; não há confirmação de que tocaram.' : 'Nenhum aparelho desta unidade recebe aviso com o aplicativo fechado.'}
          {ring.alternative ? ` Sem resposta, use o telefone alternativo: ${ring.alternative}.` : ' Defina um telefone alternativo na contingência do interfone.'}
        </Alert>
      )}
      <h2 className="font-semibold">Chamadas recentes</h2>
      {!calls.length ? (
        <Empty title="Sem chamadas recentes">O histórico de atendimento aparecerá aqui.</Empty>
      ) : (
        calls.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center gap-2 py-2 border-b border-line">
            <Badge>{states[c.state]}</Badge>
            <span className="text-sm">
              {c.mine ? 'Efetuada' : 'Recebida'} · {c.unit} · {dateTime(c.created_at, t.tenant.timezone)}
            </span>
            {!live && !busy && (c.mine || c.picked) && ['ringing', 'answered'].includes(c.state) && (
              <Button variant="secondary" onClick={() => finish(c, 'end')}>
                Encerrar chamada anterior
              </Button>
            )}
          </div>
        ))
      )}
    </>
  );
}
