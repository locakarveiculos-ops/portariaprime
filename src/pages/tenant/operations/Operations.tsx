import React, { useEffect, useRef, useState } from 'react';
import { ChartColumn, ClipboardCheck, PackageCheck, PackagePlus, RefreshCw, TrendingUp } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, Modal, toast } from '../../../components/ui';
import { EmptyState, PageHead, Panel, Stat } from '../../../components/desk';
import { friendly, newKey, rpc } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { dateTime } from '../../../lib/format';
import { navigate } from '../../../lib/router';
import { DEMO } from '../../../demo/mode';
import { Cameras } from './Video';
import { useBoardData } from './useBoardData';
import { Intercom } from './Intercom';
import { Related } from '../../../ops/Related';

const related: Record<string, string[]> = { cameras: ['mapa', 'laudo-instalacao'], 'controle-acesso': ['passagens'], interfonia: ['interfone-contingencia', 'teste-interfone'], 'central-remota': ['central-atendimento', 'painel-continuidade'], inteligencia: ['indicadores', 'resultado'] };

const pages = {
  cameras: ['cctv', 'Câmeras', 'Consulte o estado das fontes e selecione quais deseja acompanhar.'],
  'controle-acesso': [
    'access_control',
    'Controle de acesso',
    'Registre uma passagem manual com autorização de outra pessoa. Validade de 15 minutos.',
  ],
  interfonia: [
    'intercom',
    'Interfonia',
    'Chamadas de voz entre a portaria e a unidade. Mantenha o aplicativo aberto.',
  ],
  'central-remota': [
    'remote_operations',
    'Central remota',
    'Priorize os pedidos, assuma um atendimento e registre a solução.',
  ],
  inteligencia: [
    'analytics_ai',
    'Inteligência',
    'Movimentação de encomendas e alertas calculados a partir dos eventos deste condomínio.',
  ],
} as const;

export default function Operations({ area }: { area: string }) {
  const t = useTenant();
  const [key, title, info] = pages[area as keyof typeof pages];
  const enabled = t.hasModule(key);
  return (
    <section className="dk-page">
      <PageHead title={title} sub={info} />
      {!enabled ? (
        <Alert tone="warning">Módulo desligado neste condomínio.</Alert>
      ) : key === 'analytics_ai' && t.link.role !== 'admin' ? (
        <Alert tone="warning">Área da administração.</Alert>
      ) : key !== 'intercom' && !t.isStaff ? (
        <Alert tone="warning">Acesso restrito à equipe.</Alert>
      ) : (
        <div key={key} className="dk-page">
          {DEMO && (
            <p className="text-sm text-muted" role="note">Ambiente de demonstração com dados fictícios. Nenhum dispositivo real está conectado.</p>
          )}
          {key === 'intercom' ? (
            <Intercom />
          ) : key === 'cctv' ? (
            t.hasModule('concierge') ? (
              <Cameras key={t.tenant.id} />
            ) : (
              <Alert tone="warning">Ative o módulo Portaria e configure o gateway para consultar as fontes.</Alert>
            )
          ) : key === 'analytics_ai' ? (
            <Analytics />
          ) : (
            <Board module={key} />
          )}
        </div>
      )}
      <Related keys={related[area] || []} />
    </section>
  );
}

type Row = {
  id: string;
  subject: string;
  status: string;
  operator?: string;
  note?: string;
  priority: string;
  created_at: string;
  expires_at?: string;
  mine: boolean;
  own: boolean;
};
type Desk = { name: string; slug: string; waiting: number };
type BoardData = {
  manage: boolean;
  items: Row[];
  team?: { id: string; name: string; enabled: boolean }[];
  devices?: {
    id: string;
    name: string;
    simulated: boolean;
    online: boolean;
    state: string;
    capabilities: string[];
  }[];
  commands?: { id: string; device_id: string; status: string; expires_at: string; requested_at: string }[];
};
const status: Record<string, string> = {
  pending: 'Pendente',
  accepted: 'Em atendimento',
  denied: 'Negada',
  completed: 'Concluído',
  expired: 'Vencida',
  revoked: 'Revogada',
  requested: 'Solicitado',
  sent: 'Enviado',
  acknowledged: 'Recebido pelo simulador',
  physically_confirmed: 'Sensor simulado',
  failed: 'Falhou',
  unknown: 'Sem confirmação',
  rejected: 'Recusado',
};
const action: Record<string, string> = {
  claim: 'Assumir',
  release: 'Devolver à fila',
  close: 'Concluir',
  approve: 'Autorizar',
  deny: 'Negar',
  consume: 'Registrar passagem',
  revoke: 'Revogar',
  pulse_open: 'Simular pulso',
  grant: 'Autorizar operador',
  remove: 'Remover acesso',
};
function Board({ module }: { module: string }) {
  const access = module === 'access_control',
    t = useTenant(),
    id = t.tenant.id;
  const { data, load, fallback } = useBoardData<BoardData>('prime_board', module);
  const [desks, setDesks] = useState<Desk[]>([]),
    [title, setTitle] = useState(''),
    [urgent, setUrgent] = useState(false);
  const [edit, setEdit] = useState<{ id: string; label: string; act: string } | null>(null),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const key = useRef('');
  if (!key.current) key.current = newKey();
  const [history, archive] = useState(false);
  useEffect(() => {
    let valid = true;
    if (!access && data)
      rpc<Desk[]>('prime_desks')
        .then((v) => {
          if (valid) setDesks(v);
        })
        .catch(() => setDesks([]));
    return () => {
      valid = false;
    };
  }, [id, access, data]);
  if (!data) return fallback;
  const current = data.items.filter((x) => ['accepted', 'pending'].includes(x.status));
  const items = history ? data.items.filter((x) => !current.includes(x)) : current;
  const open = (act: string, row: string, label: string) => {
    setEdit({ id: row, label, act });
    setText('');
    setError('');
  };
  const run = async (act: string, row: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (['grant', 'remove'].includes(act))
        await rpc('prime_operator_set', { p_tenant: id, p_member: row, p_enabled: act === 'grant' });
      else if (act === 'pulse_open')
        await rpc('access_command_request', { p_tenant: id, p_device: row, p_action: act, p_reason: text.trim() });
      else
        await rpc('prime_task', {
          p_tenant: id,
          p_module: module,
          p_action: act,
          p_id: row,
          p_text: act === 'create' ? title.trim() : text.trim(),
          p_urgent: act === 'create' && urgent,
        });
      setEdit(null);
      setText('');
      if (act === 'create') {
        setTitle('');
        setUrgent(false);
        key.current = newKey();
        archive(false);
      }
      toast.success(act === 'pulse_open' ? 'Pedido enviado à fila de simulação.' : 'Registro atualizado.');
      await load();
    } catch (e) {
      setError(friendly(e));
      await load();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {access ? (
        <Alert>
          O registro é manual. Nenhum portão abre com a aprovação. Confirme a identidade presencialmente.
        </Alert>
      ) : desks.length > 0 && (
        <nav aria-label="Condomínios atendidos" className="dk-seg dk-sections">
          {desks.map((d) => (
            <button
              key={d.slug}
              type="button"
              aria-pressed={t.tenant.slug === d.slug}
              onClick={() => navigate('/c/' + d.slug + '/central-remota')}
            >
              {d.name} · {d.waiting} na fila
            </button>
          ))}
        </nav>
      )}
      <Panel title={access ? 'Nova autorização' : 'Novo pedido'}>
        <form
          className="dk-pad flex flex-wrap items-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run('create', key.current);
          }}
        >
          <div className="grow min-w-0 basis-60">
            <Field
              label={access ? 'Ponto de acesso e referência da visita' : 'Novo atendimento'}
              hint="Evite documentos, telefones e dados sensíveis."
            >
              <Input
                required
                minLength={4}
                maxLength={140}
                value={title}
                placeholder={access ? 'Ex. Hall social · convite 27' : 'Ex. Verificar interfone do bloco B'}
                onChange={(e) => {
                  setTitle(e.target.value);
                  key.current = newKey();
                }}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 min-h-11 sm:mt-6">
            <input
              type="checkbox"
              checked={urgent}
              onChange={(e) => {
                setUrgent(e.target.checked);
                key.current = newKey();
              }}
            />{' '}
            Urgente
          </label>
          <Button type="submit" className="sm:mt-6" disabled={busy || title.trim().length < 4}>
            {access ? 'Solicitar autorização' : 'Adicionar à fila'}
          </Button>
        </form>
      </Panel>
      {error && !edit && <Alert tone="danger">{error}</Alert>}
      <Panel
        title={history ? 'Histórico recente' : access ? 'Autorizações' : 'Fila de atendimento'}
        count={items.length}
        tools={<>
          <div className="dk-seg" role="group" aria-label="Mostrar">
            <button type="button" aria-pressed={!history} onClick={() => archive(false)}>Em aberto · {current.length}</button>
            <button type="button" aria-pressed={history} onClick={() => archive(true)}>Histórico recente</button>
          </div>
          <Button variant="ghost" className="px-3" aria-label="Atualizar fila" onClick={load}><RefreshCw size={17} /></Button>
        </>}
      >
      {!items.length ? (
        <EmptyState icon={ClipboardCheck} title={history ? 'Sem registros recentes' : 'Fila em dia'} text="Nenhum item nesta seleção." />
      ) : (
        <ul className="dk-rows">{items.map((r) => {
          const pending = r.status === 'pending';
          const actions = history
            ? []
            : access
              ? [
                  ...(pending && data.manage && !r.own ? ['approve', 'deny'] : []),
                  ...(!pending ? ['consume'] : []),
                  ...(r.own || data.manage ? ['revoke'] : []),
                ]
              : pending
                ? ['claim']
                : [...(r.mine ? ['close'] : []), ...(r.mine || data.manage ? ['release'] : [])];
          return (
            <li key={r.id} className="dk-item">
              <div>
                <h3>{r.subject}</h3>
                <span className="dk-tags">
                  <Badge tone={pending ? 'warning' : r.status === 'accepted' ? 'success' : 'neutral'}>
                    {r.status === 'accepted' && access ? 'Autorizada' : status[r.status]}
                  </Badge>
                  {r.priority === 'urgent' && <Badge tone="danger">Urgente</Badge>}
                </span>
              </div>
              <div className="dk-lines">
                <p>Pedido em {dateTime(r.created_at, t.tenant.timezone)}</p>
                {r.operator && <p>{(access ? 'Decisão de ' : 'Operador: ') + r.operator}</p>}
                {r.expires_at && !history && <p>Vence em {dateTime(r.expires_at, t.tenant.timezone)}</p>}
                {r.note && <p>{r.note}</p>}
                {access && pending && r.own && <p>Aguarde a decisão de outro responsável com permissão para aprovar.</p>}
              </div>
              <div className="dk-end">
                {actions.map((a) => (
                  <Button
                    key={a}
                    variant={['revoke', 'deny', 'release'].includes(a) ? 'secondary' : 'primary'}
                    onClick={() => open(a, r.id, r.subject)}
                  >
                    {action[a]}
                  </Button>
                ))}
              </div>
            </li>
          );
        })}</ul>
      )}
      </Panel>
      {data.items.length >= 100 && (
        <Alert>Mostrando os primeiros 100 registros, com prioridade para os abertos.</Alert>
      )}
      {!access && data.manage && (
        <Panel title="Operadores autorizados">
          <p className="dk-pad text-sm text-muted">
            Gestores da equipe têm acesso. Remover uma autorização devolve os atendimentos em andamento à fila.
          </p>
          {data.team?.map((m) => (
            <div key={m.id} className="dk-line">
              <span>{m.name}</span>
              <Button variant="secondary" onClick={() => open(m.enabled ? 'remove' : 'grant', m.id, m.name)}>
                {m.enabled ? action.remove : action.grant}
              </Button>
            </div>
          ))}
        </Panel>
      )}
      {access && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Pontos de acesso · laboratório</h2>
          {!data.devices?.length && (
            <p className="text-sm text-muted">
              Nenhum ponto pareado. A simulação exige Portaria e um gateway de teste online.
            </p>
          )}
          {data.devices?.map((d) => (
            <div className="flex gap-2 flex-wrap items-center" key={d.id}>
              <span>{d.name}</span>
              <Badge>{d.simulated ? 'Simulador' : 'Sem acionamento físico'}</Badge>
              {d.simulated && d.online && d.state === 'online' && d.capabilities.includes('pulse_open') && (
                <Button variant="secondary" onClick={() => open('pulse_open', d.id, d.name)}>
                  Simular pulso
                </Button>
              )}
            </div>
          ))}
          {data.commands?.map((c) => (
            <p key={c.id} className="text-sm text-muted">
              {dateTime(c.requested_at, t.tenant.timezone)} ·{' '}
              {data.devices?.find((d) => d.id === c.device_id)?.name} · {status[c.status] || c.status}
            </p>
          ))}
        </Card>
      )}
      {edit && (
        <Modal
          title={action[edit.act]}
          onClose={() => {
            if (!busy) {
              setEdit(null);
              setError('');
            }
          }}
        >
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(edit.act, edit.id);
            }}
          >
            <p className="font-semibold break-words">{edit.label}</p>
            {edit.act === 'consume' && (
              <Alert tone="warning">
                Confirme que verificou os dados no local. A autorização só pode ser utilizada uma vez.
              </Alert>
            )}
            {!['grant', 'remove', 'claim'].includes(edit.act) && (
              <Field label="Justificativa ou resultado">
                <Input
                  required
                  maxLength={200}
                  minLength={4}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </Field>
            )}
            {error && <Alert tone="danger">{error}</Alert>}
            <Button type="submit" loading={busy}>
              Confirmar
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}

type Stats = {
  days: { day: string; received: number; picked: number; exceptions: number }[];
  baseline: number;
  active_days: number;
  alerts: { peak: boolean; exceptions: boolean; backlog: number | null };
};
function Analytics() {
  const { data, fallback, load } = useBoardData<Stats>('prime_analytics');
  if (!data) return fallback;
  const today = data.days[data.days.length - 1];
  const top = Math.max(1, ...data.days.map((x) => Math.max(x.received, x.picked)));
  return (
    <>
      <div className="dk-stats" data-n="3">
        <Stat icon={PackagePlus} label="Recebidas hoje" value={today.received} hint="dia parcial" />
        <Stat icon={PackageCheck} tone="sea" label="Retiradas hoje" value={today.picked} hint="dia parcial" />
        <Stat icon={TrendingUp} tone="violet" label="Média diária anterior" value={data.baseline.toLocaleString('pt-BR')} hint="recebidas por dia, sete dias anteriores" />
      </div>
      <Card className="space-y-3">
        <div className="flex justify-between items-center gap-2">
          <h2 className="flex gap-2 font-semibold items-center">
            <ChartColumn size={20} />
            Últimos oito dias
          </h2>
          <Button variant="ghost" aria-label="Atualizar indicadores" onClick={load}>
            <RefreshCw size={16} />
          </Button>
        </div>
        <div className="text-xs flex flex-wrap gap-3">
          <Badge tone="accent">Recebidas</Badge>
          <Badge tone="success">Retiradas</Badge>
        </div>
        {data.days.map((d) => (
          <div key={d.day} className="flex gap-3 text-sm items-center">
            <span className="tabular-nums">{d.day.slice(5).split('-').reverse().join('/')}</span>
            <div className="grow grid gap-1">
              {[d.received, d.picked].map((v, i) => (
                <div key={i} className="bg-surface-2 rounded-full h-2">
                  <div
                    className={(i ? 'bg-emerald-500' : 'bg-primary') + ' rounded-full h-full'}
                    style={{ width: (100 * v) / top + '%' }}
                  />
                </div>
              ))}
            </div>
            <span
              className="tabular-nums text-xs min-w-16 text-right"
              aria-label={d.received + ' recebidas e ' + d.picked + ' retiradas'}
            >
              {d.received} / {d.picked}
            </span>
          </div>
        ))}
        <p className="text-xs text-muted">
          O dia atual é parcial. O alerta de volume usa a média dos sete dias anteriores mais dois desvios padrão,
          com margem mínima de três volumes.
        </p>
      </Card>
      <h2 className="font-semibold">Pontos de atenção</h2>
      {data.active_days < 4 && (
        <Alert>São necessários quatro dias com recebimentos na última semana para avaliar picos.</Alert>
      )}
      {data.alerts.peak && (
        <Alert tone="warning">
          Recebimentos acima do habitual. Verifique a capacidade de armazenamento e a escala do turno.
        </Alert>
      )}
      {data.alerts.exceptions && (
        <Alert tone="warning">
          Há {today.exceptions} evento(s) de exceção em encomendas hoje. Confira o histórico da portaria.
        </Alert>
      )}
      {!!data.alerts.backlog && (
        <Alert tone="warning">
          {data.alerts.backlog} pedido(s) aguardam há mais de 15 minutos na Central remota.
        </Alert>
      )}
      {!data.alerts.peak && !data.alerts.exceptions && !data.alerts.backlog && data.active_days >= 4 && (
        <Alert tone="success">Sem alertas pelos critérios monitorados.</Alert>
      )}
    </>
  );
}
