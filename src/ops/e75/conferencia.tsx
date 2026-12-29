/** E4 · conferência da versão antes de ativar recursos. Só leitura: abrir e baixar não gravam nada. */
import React, { useState } from 'react';
import { Alert, Badge, Button, Card, Select, Spinner } from '../../components/ui';
import { rpc } from '../../lib/api';
import { useRemote } from '../bare';
import { ActionSpec, Row, saveFile, Tone, tools, Tools, useDialog } from '../kit';
import { BUILD, database, versions } from './build';
import { SurveyDoc } from './laudo';

const CONTRACT: Row = { contratado: 'Contratado', nao_contratado: 'Não contratado', vencido: 'Vencido', indisponivel: 'Em desenvolvimento' };
const RESULT: Record<string, [string, Tone]> = { ok: ['Funcionou', 'success'], parcial: ['Funcionou em parte', 'warning'], falhou: ['Falhou', 'danger'] };
const PLACE: Row = { isolado: 'ambiente isolado', campo: 'campo', condominio: 'condomínio', bancada: 'bancada', sintetico: 'simulador' };
const HOMOLOG: Record<string, [string, Tone]> = { sim: ['Homologada', 'success'], nao: ['Não homologada', 'warning'], desconhecido: ['Homologação desconhecida', 'neutral'] };
export const testText = (t: Row | null | undefined, x: Tools) => (t ? `${RESULT[t.result][0]} em ${t.at ? x.when(t.at) : x.day(t.on)}, ${PLACE[t.place]}${t.source ? ` · ${t.source}` : ''}${t.revision ? ` · versão ${t.revision}` : ''}${t.ref ? ` · ${t.ref}` : ''}${t.who ? ` · ${t.who}` : ''}` : 'Desconhecido: nenhum ensaio registrado');
const yes = (v: boolean) => (v ? 'Sim' : 'Não');
const cell = (s: unknown) => { const c = String(s ?? ''); return `"${(/^[=+@\-\t\r]/.test(c) ? "'" + c : c).replace(/"/g, '""')}"`; };

/** Arquivo montado com o que já está na tela. A versão comercial não leva cliente, pessoa, segredo nem identificador. */
export function releaseCsv(v: Row, x: Tools) {
  const ver = versions(BUILD), com = v.level === 'comercial';
  const head = [['Conferência da versão', com ? 'Versão comercial, sem dados do cliente' : 'Uso interno'], ['Versão local', ver.local], ['Versão publicada', ver.published], ['Versão do banco', database(BUILD, v.db).text], []];
  const cols = ['Recurso', 'Contratada', 'Configurada', 'Homologada', 'Ativa', 'Último ensaio', 'Depende de', 'Responsável', 'Alternativa manual', ...(com ? [] : ['Pausada', 'Pessoas sem acesso', 'Retorno'])];
  const rows = v.modules.map((m: Row) => [m.name, yes(m.contracted), yes(m.configured), m.homologated === 'sim' ? 'Sim' : m.homologated === 'nao' ? 'Não' : 'Desconhecido', yes(m.active), testText(m.test, x), (com ? m.needs : m.missing.map((n: Row) => n.name)).join(', ') || 'Nada pendente', m.owner || 'Desconhecido', m.manual || 'Desconhecida', ...(com ? [] : [yes(m.paused), m.denied, m.rollback.join(' ')])]);
  return '\ufeff' + [...head, cols, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
}

const SHOW: [string, string, (m: Row) => boolean][] = [['contratados', 'Contratados', (m) => m.contracted], ['pendentes', 'Com algo a resolver', (m) => m.contracted && (!m.active || !m.configured || !m.test || m.test.result !== 'ok' || m.homologated === 'nao')], ['todos', 'Todos', () => true]];
function Rows({ v, x, extra }: { v: Row; x: Tools; extra?: (m: Row) => React.ReactNode }) {
  const [show, setShow] = useState('contratados'), rows = v.modules.filter(SHOW.find(([k]) => k === show)![2]), com = v.level === 'comercial';
  return <div className="space-y-3"><label className="flex flex-wrap items-center gap-2 text-sm"><span>Mostrar</span><Select className="max-w-60" value={show} onChange={(e) => setShow(e.target.value)}>{SHOW.map(([k, l, f]) => <option key={k} value={k}>{l} ({v.modules.filter(f).length})</option>)}</Select></label>
    {!rows.length ? <Alert>Nenhum recurso nesta seleção.</Alert> : <ul className="divide-y divide-line border-y border-line" aria-label="Recursos conferidos">{rows.map((m: Row) => { const h = HOMOLOG[m.homologated]; return <li key={m.key || m.name} className="py-3 space-y-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2"><h4 className="font-semibold min-w-0 break-words">{m.name}</h4><span className="flex flex-wrap gap-1"><Badge tone={m.active ? 'success' : 'neutral'}>{m.active ? 'Ativa' : 'Inativa'}</Badge><Badge tone={h[1]}>{h[0]}</Badge></span></div>
      <details><summary className="cursor-pointer min-h-11 content-center">{m.test ? testText({ ...m.test, source: null, ref: null, who: null, revision: null }, x) : 'Último ensaio desconhecido'} · ver detalhes</summary>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2 pb-2">{([['Contratada', com ? yes(m.contracted) : CONTRACT[m.contract] + (m.valid_until ? ` até ${x.when(m.valid_until)}` : '')], ['Configurada', yes(m.configured) + (m.paused ? ', pausada pelo condomínio' : '')], ...(com ? [] : [['Permissão das pessoas', m.denied ? `${m.denied} sem acesso` : 'Sem restrição']]), ['Dependências', (com ? m.needs.join(', ') : m.missing.map((n: Row) => `${n.name}: ${n.why}`).join(' ')) || 'Nada pendente'], ['Último ensaio', testText(m.test, x)], ['Responsável', m.owner || 'Desconhecido'], ['Alternativa manual', m.manual || 'Desconhecida']] as [string, string][]).map(([l, t]) => <div key={l} className="min-w-0"><dt className="text-muted">{l}</dt><dd className="break-words">{t}</dd></div>)}</dl>
        {m.rollback && <><p className="font-medium">Como voltar atrás</p><ol className="list-decimal pl-5 pb-2">{m.rollback.map((s: string) => <li key={s}>{s}</li>)}</ol></>}{extra?.(m)}</details></li>; })}</ul>}</div>;
}
function Versions({ v, x }: { v: Row; x: Tools }) {
  const ver = versions(BUILD), db = database(BUILD, v.db);
  return <dl className="grid gap-3 sm:grid-cols-3 text-sm">{([['Versão local', ver.local], ['Versão publicada', ver.published], ['Versão do banco', db.text]] as const).map(([l, t]) => <div key={l} className="rounded-xl border border-line p-3 min-w-0"><dt className="text-muted">{l}</dt><dd className={`font-semibold break-words ${l === 'Versão do banco' && db.tone === 'warning' ? 'text-danger' : ''}`}>{t}</dd></div>)}{v.saved_list && <div className="sm:col-span-3"><dt className="text-muted">Lista de recursos para voltar</dt><dd>Versão {v.saved_list.number}, de {x.when(v.saved_list.at)}, em Entrada em operação.</dd></div>}</dl>;
}
const NOTE = 'Contratada, configurada, homologada e ativa são situações diferentes. Sem evidência, o resultado é desconhecido. Consultar e baixar não mudam nada.';

/** Configurações, Recursos e acessos (síndico): detalhe do próprio condomínio, carregado só ao abrir. */
export function ReleaseCard({ tenant, tz }: { tenant: string; tz: string }) {
  const [open, setOpen] = useState(false);
  return <Card className="space-y-3"><h2 className="font-semibold">Conferência da versão</h2><p className="text-sm text-muted">{NOTE}</p>{open ? <Mine tenant={tenant} tz={tz} /> : <Button variant="secondary" onClick={() => setOpen(true)}>Conferir agora</Button>}</Card>;
}
function Mine({ tenant, tz }: { tenant: string; tz: string }) {
  const x = tools(tz), ops = useRemote(() => rpc('release_check', { p_tenant: tenant }), async () => ({}), [tenant]), v = ops.view;
  if (ops.error) return <Alert tone="danger">{ops.error} <button className="underline min-h-11" onClick={() => void ops.reload()}>Tentar novamente</button></Alert>;
  return !v ? <Spinner /> : <div className="space-y-4"><Versions v={v} x={x} /><Rows v={v} x={x} /><Button variant="secondary" onClick={() => saveFile('conferencia-da-versao.csv', releaseCsv(v, x), 'text/csv')}>Baixar conferência</Button></div>;
}

/** Super Admin, ficha do condomínio: o servidor decide o nível de detalhe pelo papel de quem consulta. */
export function PlatformRelease({ tenant, capabilities }: { tenant: string; capabilities: string[] }) {
  const [open, setOpen] = useState(false);
  return <div className="rounded-xl border border-line p-3 space-y-3 text-sm"><h3 className="font-semibold">Conferência da versão</h3><p className="text-muted">{NOTE}</p>{open ? <Full tenant={tenant} manage={capabilities.includes('modules_manage')} /> : <Button variant="secondary" onClick={() => setOpen(true)}>Conferir versão e recursos</Button>}</div>;
}
function Full({ tenant, manage }: { tenant: string; manage: boolean }) {
  const x = tools('America/Sao_Paulo'), [doc, setDoc] = useState<Row | null>(null), [error, setError] = useState('');
  const ops = useRemote(() => rpc('platform_release_check', { p_tenant: tenant }), (_, d, request) => rpc('platform_release_test', { p_tenant: tenant, p_module: d.key, p_result: d.result, p_place: d.place, p_revision: d.revision ?? null, p_evidence: d.evidence, p_request: request }), [tenant]), dlg = useDialog({ area: 'release', title: 'Conferência' }, ops), v = ops.view;
  const get = async (f: () => Promise<void>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); } };
  const record: ActionSpec = { a: 'test', l: 'Registrar ensaio', x: (r) => ({ id: undefined, key: r!.key }), ok: 'Ensaio registrado. Nenhum recurso foi ligado.', help: 'Só registra a referência. Não liga, não contrata e não aprova equipamento.', f: [{ n: 'result', l: 'Resultado', t: 'select', r: true, o: [['ok', 'Funcionou'], ['parcial', 'Funcionou em parte'], ['falhou', 'Falhou']] }, { n: 'place', l: 'Onde foi feito', t: 'select', r: true, d: 'isolado', o: [['isolado', 'Ambiente isolado'], ['campo', 'No local, em uso real']] }, { n: 'revision', l: 'Versão testada', d: BUILD.revision || undefined }, { n: 'evidence', l: 'Referência do relatório', r: true, max: 160, h: 'Sem nome de cliente, endereço de rede ou senha.' }] };
  if (ops.error) return <Alert tone="danger">{ops.error} <button className="underline min-h-11" onClick={() => void ops.reload()}>Tentar novamente</button></Alert>;
  if (!v) return <Spinner />;
  return <div className="space-y-4"><Versions v={v} x={x} />{v.level === 'comercial' && <Alert>Seu papel vê a versão comercial, sem dados do cliente.</Alert>}<Rows v={v} x={x} extra={(m) => manage && m.contract !== 'indisponivel' && <Button variant="secondary" onClick={() => dlg.open(record, m)}>Registrar ensaio</Button>} />
    <div className="flex flex-wrap gap-2">{v.level !== 'comercial' && <Button variant="secondary" onClick={() => saveFile('conferencia-interna.csv', releaseCsv(v, x), 'text/csv')}>Baixar uso interno</Button>}<Button variant="secondary" onClick={() => void get(async () => saveFile('conferencia-comercial.csv', releaseCsv(await rpc('platform_release_check', { p_tenant: tenant, p_commercial: true }), x), 'text/csv'))}>Baixar versão comercial</Button><Button variant="secondary" onClick={() => void get(async () => { const r = (await rpc('platform_site_survey', { p_tenant: tenant })).report; if (!r) throw new Error('O condomínio ainda não emitiu laudo de instalação.'); setDoc(r); })}>Ver laudo comercial</Button></div>
    {error && <Alert tone="warning">{error}</Alert>}{doc && <SurveyDoc r={doc} x={x} onClose={() => setDoc(null)} />}{dlg.node}</div>;
}
