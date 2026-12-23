import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { api, rpc } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { PALETTES, applyTheme, contrast, publicLogoUrl, themeVars } from '../../../lib/theme';
import { useSindico } from '../atlantico/context';
import { uploadLogo } from '../../../lib/files';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner, useAction } from '../../../components/ui';

const DEFAULTS = { color_primary: '#101F30', color_secondary: '#126B61', color_accent: '#C8AB78' };

/** Pergunta antes de sair da página com alterações não salvas. */
export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const on = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [dirty]);
}

/** O painel do síndico tem cores próprias: aplica as da marca em edição só neste cartão. */
function brandPreview(form: any, mode: 'light' | 'dark') {
  const v = themeVars(form, { mode: 'condo', palette: 'condo', text: 'normal' }, mode);
  return Object.fromEntries(['--c-primary', '--c-primary-fg', '--c-secondary', '--c-accent'].filter((k) => v[k]).map((k) => [k, v[k]])) as React.CSSProperties;
}

export function BrandingCard() {
  const t = useTenant();
  const b = t.branding || {};
  const [form, setForm] = useState({
    display_name: b.display_name || t.tenant.name, color_primary: b.color_primary || DEFAULTS.color_primary,
    color_secondary: b.color_secondary || DEFAULTS.color_secondary, color_accent: b.color_accent || DEFAULTS.color_accent,
    theme: b.theme || 'light', logo_path: b.logo_path || null,
  });
  const { busy, run } = useAction();
  const sindico = useSindico();
  const preview = () => applyTheme(form as any);
  useEffect(() => { preview(); /* prévia ao vivo */ }, [form]); // eslint-disable-line react-hooks/exhaustive-deps

  const ratio = contrast(form.color_primary, '#FFFFFF');
  const ratioDark = contrast(form.color_primary, '#18283A');
  const legible = Math.max(ratio, ratioDark) >= 4.5;

  const save = () => run(async () => {
    if (!legible) throw new Error('A cor primária não tem contraste suficiente com o texto. Escolha um tom mais escuro ou mais claro.');
    const { error } = await supabase.from('tenant_branding').update({ ...form, display_name: form.display_name.trim() || null }).eq('tenant_id', t.tenant.id);
    if (error) throw new Error('Não foi possível salvar a marca.');
    await t.reload();
  }, 'Marca salva.');

  const reset = () => setForm({ ...form, ...DEFAULTS, theme: 'light' });
  const dirty = JSON.stringify(form) !== JSON.stringify({
    display_name: b.display_name || t.tenant.name, color_primary: b.color_primary || DEFAULTS.color_primary,
    color_secondary: b.color_secondary || DEFAULTS.color_secondary, color_accent: b.color_accent || DEFAULTS.color_accent,
    theme: b.theme || 'light', logo_path: b.logo_path || null,
  });
  useUnsaved(dirty);
  if (!t.can('settings')) return null;
  return (
    <Card className="space-y-4" data-tour="config-marca" style={sindico ? brandPreview(form, sindico.theme) : undefined}>
      <p className="font-semibold">Marca do condomínio</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Nome exibido"><Input value={form.display_name} maxLength={80} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></Field>
        <Field label="Tema">
          <Select value={form.theme} onChange={(e) => setForm({ ...form, theme: e.target.value as any })}>
            <option value="light">Claro</option><option value="dark">Escuro</option><option value="system">Seguir o dispositivo</option>
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-3 gap-4">
        {(['color_primary', 'color_secondary', 'color_accent'] as const).map((k) => (
          <Field key={k} label={{ color_primary: 'Primária', color_secondary: 'Secundária', color_accent: 'Destaque' }[k]}>
            <input type="color" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className="h-11 w-full rounded-xl border border-line bg-surface p-1" />
          </Field>
        ))}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Temas prontos</p>
        <div role="group" aria-label="Temas prontos" className="flex flex-wrap gap-2">
          {PALETTES.map((p) => {
            const on = form.color_primary.toLowerCase() === p.light.primary.toLowerCase() && form.color_secondary.toLowerCase() === p.light.secondary.toLowerCase();
            return <button key={p.id} type="button" aria-pressed={on} onClick={() => setForm({ ...form, color_primary: p.light.primary, color_secondary: p.light.secondary, color_accent: p.light.accent })}
              className={`flex items-center gap-2 rounded-xl border px-3 min-h-11 text-sm ${on ? 'border-primary ring-2 ring-primary/30' : 'border-line hover:bg-surface-2'}`}>
              <span className="flex gap-0.5" aria-hidden>{[p.light.primary, p.light.secondary, p.light.accent].map((c) => <span key={c} className="h-4 w-4 rounded-full border-2 border-surface" style={{ background: c }} />)}</span>{p.name}
            </button>;
          })}
        </div>
        <p className="text-xs text-muted">Define as cores padrão do condomínio. Cada morador e porteiro ainda pode escolher claro/escuro e outra paleta só para si, em Aparência.</p>
      </div>
      {!legible && <Alert tone="warning">Contraste baixo: textos sobre a cor primária ficariam ilegíveis.</Alert>}
      <div className="flex items-center gap-4">
        {form.logo_path ? <img src={publicLogoUrl(form.logo_path)!} alt="Logo atual" className="h-16 w-16 object-contain rounded-lg bg-surface-2" /> : <span className="text-sm text-muted">Sem logo</span>}
        <label className="text-sm">
          <span className="sr-only">Enviar logo</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) run(async () => setForm({ ...form, logo_path: await uploadLogo(t.tenant.id, f) }), 'Logo enviado. Clique em salvar.');
          }} />
        </label>
        {form.logo_path && <Button variant="ghost" onClick={() => setForm({ ...form, logo_path: null })}>Remover logo</Button>}
      </div>
      <div className="rounded-xl p-4 bg-primary text-primary-fg"><p className="font-semibold">{form.display_name}</p><p className="text-sm opacity-80">Prévia do cabeçalho e botões</p></div>
      <p className="text-xs text-muted">Este logo também é usado no portal, no aplicativo e nos comprovantes em PDF (os já emitidos não mudam).</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save} loading={busy} disabled={!dirty}>Salvar</Button>
        <Button variant="secondary" onClick={reset}>Restaurar padrão</Button>
        {dirty && <span className="text-sm text-warning">Alterações não salvas</span>}
      </div>
    </Card>
  );
}

export function StorageCard() {
  const t = useTenant();
  const [concierges, setConcierges] = useState<any[] | null>(null);
  const [locs, setLocs] = useState<any[]>([]);
  const { busy, run } = useAction();
  const load = useCallback(async () => {
    const [{ data: c }, { data: l }] = await Promise.all([
      supabase.from('concierge_locations').select('*').eq('tenant_id', t.tenant.id).order('created_at'),
      supabase.from('storage_locations').select('*').eq('tenant_id', t.tenant.id).order('sort_order').order('code'),
    ]);
    setConcierges(c || []);
    setLocs(l || []);
  }, [t.tenant.id]);
  useEffect(() => { load(); }, [load]);
  if (t.link.role !== 'admin') return null;

  const addLoc = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const form = e.currentTarget;
    run(async () => {
      const { error } = await supabase.from('storage_locations').insert({
        tenant_id: t.tenant.id, concierge_location_id: f.get('concierge'), code: String(f.get('code')).trim(),
        rack: String(f.get('rack') || '').trim() || null, shelf: String(f.get('shelf') || '').trim() || null,
        notes: String(f.get('notes') || '').trim() || null, capacity: Number(f.get('capacity')), is_contingency: f.get('contingency') === 'on', sort_order: locs.length + 1,
      });
      if (error) throw new Error(/unique|duplicate/.test(error.message) ? 'Já existe um local com esse código.' : 'Não foi possível salvar.');
      form.reset();
      await load();
    }, 'Local adicionado.');
  };
  const addConcierge = () => {
    const name = prompt('Nome da portaria');
    if (name) run(async () => {
      const { error } = await supabase.from('concierge_locations').insert({ tenant_id: t.tenant.id, name });
      if (error) throw new Error(error.message.replace(/^.*?:\s*/, ''));
      await load();
    }, 'Portaria adicionada.');
  };
  const toggle = (l: any) => run(async () => {
    const { error } = await supabase.from('storage_locations').update({ active: !l.active }).eq('id', l.id);
    if (error) throw new Error('Não foi possível atualizar.');
    await load();
  });

  return (
    <Card className="space-y-3" data-tour="config-locais">
      <div className="flex justify-between items-center"><p className="font-semibold">Portarias e locais de guarda</p><Button variant="ghost" onClick={addConcierge}>Nova portaria</Button></div>
      {!concierges ? <Spinner /> : (
        <>
          <p className="text-sm text-muted">Portarias: {concierges.map((c) => c.name).join(', ')}</p>
          <ul className="divide-y divide-line text-sm">
            {locs.map((l) => (
              <li key={l.id} className="py-2 flex justify-between items-center">
                <span className={l.active ? '' : 'line-through text-muted'}>{l.code}{l.rack || l.shelf ? ` — ${[l.rack, l.shelf].filter(Boolean).join(' › ')}` : ''} · capacidade {l.capacity}{l.notes ? ` · ${l.notes}` : ''} {l.is_contingency && <Badge tone="warning">contingência</Badge>}</span>
                <Button variant="ghost" onClick={() => toggle(l)}>{l.active ? 'Desativar' : 'Reativar'}</Button>
              </li>
            ))}
          </ul>
          <form onSubmit={addLoc} className="grid sm:grid-cols-4 gap-2 items-end">
            <Field label="Portaria"><Select name="concierge">{concierges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Código curto"><Input name="code" required maxLength={20} placeholder="A-2" /></Field>
            <Field label="Estante"><Input name="rack" maxLength={40} placeholder="Estante A" /></Field>
            <Field label="Prateleira"><Input name="shelf" maxLength={40} placeholder="Prateleira 2" /></Field>
            <Field label="Observação"><Input name="notes" maxLength={300} placeholder="Itens grandes no chão" /></Field>
            <Field label="Capacidade"><Input name="capacity" type="number" min={1} max={1000} required defaultValue={20} /></Field>
            <label className="flex items-center gap-2 text-sm min-h-11"><input type="checkbox" name="contingency" /> Contingência</label>
            <Button type="submit" loading={busy}>Adicionar</Button>
          </form>
        </>
      )}
    </Card>
  );
}

export function ChannelsCard() {
  const t = useTenant();
  const [s, setS] = useState<any>(null);
  const { busy, run } = useAction();
  useEffect(() => { supabase.from('tenant_settings').select('*').eq('tenant_id', t.tenant.id).single().then(({ data }) => setS(data)); }, [t.tenant.id]);
  if (!s || !t.can('settings')) return null;
  const save = () => run(async () => {
    const { error } = await supabase.from('tenant_settings').update({
      resident_release_minutes: Number(s.resident_release_minutes ?? 60),
      notify_whatsapp: s.notify_whatsapp, notify_email: s.notify_email, notify_push: s.notify_push,
      qr_ttl_hours: Number(s.qr_ttl_hours), max_residents_per_unit: Number(s.max_residents_per_unit),
    }).eq('tenant_id', t.tenant.id);
    if (error) throw new Error('Não foi possível salvar.');
  }, 'Preferências salvas.');
  return (
    <Card className="space-y-3" data-tour="config-canais">
      <p className="font-semibold">Avisos e regras</p>
      <div className="flex flex-wrap gap-4 text-sm">
        {[['notify_email', 'E-mail'], ['notify_push', 'Notificação no app'], ['notify_whatsapp', 'WhatsApp']].map(([k, l]) => (
          <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.checked })} /> {l}</label>
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Liberar novas encomendas ao morador após"><Select value={s.resident_release_minutes ?? 60} onChange={e => setS({ ...s, resident_release_minutes: Number(e.target.value) })}>
          {[...new Set([0, 15, 30, 60, 90, 120, 180, 240, Number(s.resident_release_minutes ?? 60)])].sort((a,b) => a-b).map(m => <option key={m} value={m}>{m === 0 ? 'Imediatamente' : `${m} minutos`}</option>)}
        </Select></Field>
        <Field label="Validade do QR de retirada (horas)"><Input type="number" min={1} max={720} value={s.qr_ttl_hours} onChange={(e) => setS({ ...s, qr_ttl_hours: e.target.value })} /></Field>
        <Field label="Máximo de moradores por unidade"><Input type="number" min={1} max={50} value={s.max_residents_per_unit} onChange={(e) => setS({ ...s, max_residents_per_unit: e.target.value })} /></Field>
      </div>
      <p className="text-sm text-muted">O prazo conta a partir do registro. Até lá, só a equipe vê a encomenda. O QR e os avisos ao morador são liberados depois. Alterações valem apenas para novos registros.</p>
      <Button onClick={save} loading={busy}>Salvar</Button>
    </Card>
  );
}

export function WhatsAppCard() {
  const t = useTenant();
  const [st, setSt] = useState<{ connected: boolean; phone?: string | null } | null>(null);
  const [connectPhone, setConnectPhone] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, run } = useAction();

  const fmtBrPhone = (p?: string | null) => p ? p.replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3') : '';

  const fetchStatus = useCallback(async () => {
    const s = await api<{ connected: boolean; phone?: string | null }>('/api/whatsapp/status', { tenantId: t.tenant.id });
    setSt(s);
    if (s.phone) setConnectPhone((cur) => cur || fmtBrPhone(s.phone));
    if (s.connected) { setQr(null); setPairingCode(null); }
    return s;
  }, [t.tenant.id]);

  useEffect(() => {
    if (!t.can('settings')) return;
    fetchStatus().catch(() => {});
  }, [fetchStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const waitingPair = Boolean((qr || pairingCode) && !st?.connected);
  useEffect(() => {
    if (!waitingPair) return;
    let count = 0;
    const id = setInterval(() => {
      if (++count > 36) { clearInterval(id); return; }
      fetchStatus().catch(() => {});
    }, 5000);
    return () => clearInterval(id);
  }, [waitingPair, fetchStatus]);

  if (!t.can('settings')) return null;

  const check = () => run(async () => { await fetchStatus(); });
  const disconnect = () => {
    if (!confirm('Desconectar o WhatsApp atual deste condomínio? Os avisos e o autoatendimento aguardam até reconectar.')) return;
    run(async () => {
      await api('/api/whatsapp/logout', { tenantId: t.tenant.id });
      setSt({ connected: false, phone: st?.phone });
      setQr(null);
      setPairingCode(null);
    }, 'WhatsApp desconectado.');
  };

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">WhatsApp do condomínio (Evolution API)</p>
        {st && <Badge tone={st.connected ? 'success' : 'warning'}>{st.connected ? 'Conectado' : waitingPair ? 'Aguardando pareamento' : 'Não conectado'}</Badge>}
      </div>
      <p className="text-sm text-muted">
        Conecte o número exclusivo deste condomínio. Por ele saem os avisos automáticos e funciona o autoatendimento do morador com botões
        (sempre validado por número, e-mail e token enviado por e-mail).
      </p>
      {st?.connected && st.phone && (
        <p className="text-sm">Número vinculado: <strong>{fmtBrPhone(st.phone)}</strong></p>
      )}

      {!st?.connected && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const r = await api<{ alreadyConnected?: boolean; qrCodeBase64?: string | null; pairingCode?: string | null; phone?: string | null }>(
              '/api/whatsapp/connect',
              { tenantId: t.tenant.id, phone: connectPhone },
            );
            if (r.alreadyConnected) {
              setSt({ connected: true, phone: r.phone || st?.phone });
              setQr(null);
              setPairingCode(null);
            } else {
              setQr(r.qrCodeBase64 || null);
              setPairingCode(r.pairingCode || null);
              setSt({ connected: false, phone: r.phone || st?.phone });
            }
          });
        }}>
          <div className="flex-1 min-w-[14rem]">
            <Field label="Número do WhatsApp do condomínio (com DDD)" hint="Gera sempre o código de 8 dígitos e o QR Code juntos.">
              <Input inputMode="tel" value={connectPhone} onChange={(e) => setConnectPhone(e.target.value)} placeholder="11 99999-0000" required />
            </Field>
          </div>
          <Button type="submit" loading={busy}>{waitingPair ? 'Atualizar código e QR' : 'Gerar código e QR Code'}</Button>
        </form>
      )}

      {(pairingCode || qr) && !st?.connected && (
        <div className="grid sm:grid-cols-2 gap-4 rounded-xl border border-line bg-surface-2 p-4">
          {pairingCode && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Opção 1 · Código de pareamento</p>
              <div className="flex items-center gap-2">
                <span className="font-mono text-2xl font-bold tracking-widest bg-surface px-3 py-2 rounded-lg border border-line select-all">{pairingCode}</span>
                <Button type="button" variant="secondary" onClick={() => {
                  navigator.clipboard?.writeText(pairingCode.replace(/[^A-Z0-9]/gi, '')).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }).catch(() => {});
                }}>{copied ? 'Copiado!' : 'Copiar'}</Button>
              </div>
              <p className="text-xs text-muted">No celular do condomínio: <strong>WhatsApp › Aparelhos conectados › Conectar aparelho › Conectar com número de telefone</strong> e digite o código acima.</p>
            </div>
          )}
          {qr && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Opção 2 · QR Code</p>
              <img src={qr} alt="QR Code para conectar o WhatsApp do condomínio" className="w-48 h-48 bg-white p-2 rounded-xl border border-line" />
              <p className="text-xs text-muted">Ou aponte a câmera em <strong>WhatsApp › Aparelhos conectados › Conectar aparelho</strong>.</p>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" loading={busy} onClick={check}>Verificar conexão</Button>
        {st?.connected && <Button variant="ghost" loading={busy} onClick={disconnect}>Desconectar / Trocar número</Button>}
      </div>

      <form className="flex flex-wrap items-end gap-2 pt-2 border-t border-line" onSubmit={(e) => {
        e.preventDefault();
        const phone = String(new FormData(e.currentTarget).get('phone') || '');
        run(async () => { await api('/api/whatsapp/test', { tenantId: t.tenant.id, phone }); }, 'Teste aceito pelo WhatsApp. Confira o celular informado.');
      }}>
        <Field label="Enviar teste para (número autorizado)"><Input name="phone" inputMode="tel" placeholder="11 99999-0000" required /></Field>
        <Button type="submit" variant="secondary" loading={busy}>Enviar teste</Button>
      </form>
    </Card>
  );
}

const META_EVENT_LABEL: Record<string, string> = {
  package_received: 'Chegada de encomenda', package_reminder: 'Lembrete de retirada', package_picked_up: 'Retirada confirmada',
  access_received: 'Cadastro recebido', access_approved: 'Cadastro aprovado', access_rejected: 'Cadastro não aprovado',
};
interface MetaFailure { unit: string; phone_end: string; code: number | null; title: string | null; at: string }
interface MetaStatus { active: boolean; display_phone?: string | null; activated_at?: string; events?: string[]; consent_mode?: string;
  last7?: { reserved: number; accepted: number; delivered: number; read: number; failed: number; failures?: MetaFailure[] } }

/** Códigos mais comuns da Cloud API em linguagem de síndico (o que fazer no cadastro). */
const META_FAIL_REASON: Record<number, string> = {
  131026: 'Número sem WhatsApp ou não pode receber. Confira o celular no cadastro.',
  131049: 'A Meta segurou o envio para preservar o engajamento deste número. Ele recebe push e e-mail.',
  131050: 'O morador bloqueou mensagens do condomínio no WhatsApp.',
  131047: 'Fora da janela de 24 horas para resposta livre.',
  131051: 'Tipo de mensagem não suportado neste aparelho.',
  131000: 'Falha temporária da Meta.',
  130472: 'Número em experimento da Meta; a mensagem não foi entregue.',
};
const metaFailText = (f: MetaFailure) => (f.code != null && META_FAIL_REASON[f.code]) || f.title || 'Motivo não informado pela Meta.';

/** Canal oficial (Meta): situação e resultado dos últimos 7 dias. A ativação é feita pela equipe Portaria Prime. */
export function OfficialWhatsAppCard() {
  const t = useTenant();
  const [st, setSt] = useState<MetaStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!t.can('settings')) return;
    api<MetaStatus>('/api/whatsapp/meta-status', { tenantId: t.tenant.id }).then(setSt, () => setFailed(true));
  }, [t.tenant.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!t.can('settings')) return null;
  const n = st?.last7;
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">WhatsApp oficial (API da Meta)</p>
        {st && <Badge tone={st.active ? 'success' : 'neutral'}>{st.active ? 'Ativo' : 'Não ativado'}</Badge>}
      </div>
      {failed ? <Alert tone="warning">Não foi possível consultar o canal oficial agora.</Alert> : !st ? <Spinner /> : st.active ? (
        <>
          <p className="text-sm">Número do condomínio: <strong>{st.display_phone || 'registrado na Meta'}</strong></p>
          <p className="text-sm text-muted">
            Os avisos abaixo saem pela API oficial, sem depender de celular conectado.{' '}
            {st.consent_mode === 'explicit'
              ? <>O morador precisa autorizar pelo WhatsApp no cadastro ou em <strong>Minha conta</strong>.</>
              : 'Recebem os moradores com WhatsApp ligado no cadastro.'}{' '}
            Responder <strong>SAIR</strong> cancela os avisos. Pelo mesmo número o morador consulta encomendas e QR Code com <strong>menu</strong>.
          </p>
          {st.events?.length ? (
            <ul className="flex flex-wrap gap-2">
              {st.events.map((e) => <li key={e}><Badge tone="neutral">{META_EVENT_LABEL[e] || e}</Badge></li>)}
            </ul>
          ) : <Alert tone="info">Avisos aguardando a aprovação dos modelos pela Meta. Eles começam sozinhos assim que forem aprovados.</Alert>}
          {n && (
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
              {([['Enviados', n.accepted], ['Entregues', n.delivered], ['Lidos', n.read], ['Falhas', n.failed]] as const).map(([label, value]) => (
                <div key={label} className="rounded-xl border border-line p-2"><dt className="text-xs text-muted">{label} (7 dias)</dt><dd className="text-lg font-semibold">{value}</dd></div>
              ))}
            </dl>
          )}
          {!!n?.failures?.length && (
            <details className="rounded-xl border border-line p-2 text-sm">
              <summary className="cursor-pointer font-medium">Avisos não entregues ({n.failures.length}) — confira o cadastro</summary>
              <ul className="mt-2 divide-y divide-line">
                {n.failures.map((f) => (
                  <li key={`${f.unit}-${f.phone_end}-${f.at}`} className="py-1.5">
                    <p><strong>{f.unit}</strong> · celular final {f.phone_end}</p>
                    <p className="text-xs text-muted">{metaFailText(f)}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="text-xs text-muted">“Entregues” e “Lidos” vêm da confirmação da própria Meta. Avisos anteriores à ativação não são reenviados.</p>
        </>
      ) : (
        <p className="text-sm text-muted">
          Com a API oficial, o condomínio usa o próprio número sem QR Code nem celular conectado. Para ativar, peça à equipe Portaria Prime:
          é preciso um número registrado na conta do WhatsApp Business do condomínio e a aprovação dos modelos de aviso pela Meta.
        </p>
      )}
    </Card>
  );
}

/** Saúde dos avisos: worker, fila, falhas e reenvio. Destinatários mascarados. */
export function NotificationHealthCard() {
  const t = useTenant();
  const [h, setH] = useState<any>(null);
  const { busy, run } = useAction();
  const [pdf, setPdf] = useState<any>(null);
  const load = useCallback(() => Promise.all([
    rpc('notification_health', { p_tenant: t.tenant.id }).then(setH).catch(() => setH(null)),
    rpc('receipt_pdf_health', { p_tenant: t.tenant.id }).then(setPdf).catch(() => setPdf(null)),
  ]), [t.tenant.id]);
  useEffect(() => { load(); }, [load]);
  if (!h) return null;
  const last = h.worker_last_run ? new Date(h.worker_last_run) : null;
  const stale = !last || Date.now() - last.getTime() > 15 * 60_000;
  const CH: Record<string, string> = { whatsapp: 'WhatsApp', email: 'E-mail', push: 'Push' };
  const ST: Record<string, string> = { queued: 'na fila', sending: 'enviando', accepted: 'aceito pelo provedor', delivered: 'entregue',
    failed_retryable: 'falhou (vai tentar de novo)', failed_final: 'falha final', disabled: 'desativado/sem canal', hold: 'aguardando o PDF' };
  return (
    <Card className="space-y-3" data-tour="config-avisos">
      <div className="flex items-center justify-between"><p className="font-semibold">Avisos e WhatsApp — diagnóstico</p><Button variant="ghost" onClick={load}>Atualizar</Button></div>
      <Alert tone={stale ? 'danger' : 'success'}>{last ? `Última execução do envio: ${last.toLocaleString('pt-BR')}.` : 'O envio automático ainda não executou.'}{stale ? ' Avisos podem estar parados; contate o suporte.' : ''}</Alert>
      {h.whatsapp && <p className="text-sm">WhatsApp: {h.whatsapp.enabled ? 'conectado' : 'não conectado'}</p>}
      <p className="text-sm text-muted">Últimos 7 dias. “Aceito pelo provedor” significa que o WhatsApp/serviço recebeu a mensagem, não que o morador leu.</p>
      <ul className="text-sm grid sm:grid-cols-2 gap-1">
        {Object.entries(h.counts || {}).map(([k, n]) => { const [c, s] = k.split(':'); return <li key={k}>{CH[c] || c}: {ST[s] || s} — <strong>{String(n)}</strong></li>; })}
      </ul>
      {pdf && <p className="text-sm">Comprovantes PDF (7 dias): {Object.entries(pdf.counts || {}).map(([k, n]) => `${{ ready: 'prontos', pending: 'na fila', processing: 'gerando', failed: 'com falha' }[k] || k} ${n}`).join(' · ') || 'nenhum'}</p>}
      {pdf?.failed?.map((r: any) => (
        <div key={r.id} className="flex flex-wrap justify-between gap-2 text-sm"><span>Comprovante {r.protocol}: {r.error || 'falha'}</span>
          <Button variant="secondary" loading={busy} onClick={() => run(async () => { await rpc('retry_receipt_pdf', { p_tenant: t.tenant.id, p_receipt: r.id }); await load(); }, 'Comprovante na fila de geração.')}>Gerar novamente</Button></div>
      ))}
      {h.failures?.length > 0 && (
        <ul className="divide-y divide-line text-sm">
          {h.failures.map((f: any) => (
            <li key={f.id} className="py-2 flex flex-wrap justify-between gap-2">
              <span>{CH[f.channel] || f.channel} para {f.recipient} · {f.error || 'erro'}{f.ambiguous ? ' (pode ter sido enviado; confira antes de reenviar)' : ''}</span>
              {f.final && <Button variant="secondary" loading={busy} onClick={() => run(async () => { await rpc('retry_notification_job', { p_tenant: t.tenant.id, p_job: f.id }); await load(); }, 'Reenvio agendado.')}>Reenviar</Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function TotemCard() {
  const t = useTenant();
  const [devices, setDevices] = useState<any[]>([]);
  const [code, setCode] = useState<string | null>(null);
  const { busy, run } = useAction();
  const load = useCallback(async () => {
    const { data } = await supabase.from('device_enrollments').select('id, name, status, last_seen_at, created_at').eq('tenant_id', t.tenant.id).order('created_at', { ascending: false });
    setDevices(data || []);
  }, [t.tenant.id]);
  useEffect(() => { load(); }, [load]);
  if (!t.can('settings')) return null;
  return (
    <Card className="space-y-3" data-tour="config-totem">
      <p className="font-semibold">Totem de autoatendimento</p>
      <p className="text-sm text-muted">No tablet da portaria, abra <strong>{location.host}/c/{t.tenant.slug}/totem</strong> e digite o código de pareamento (vale 15 minutos). O totem lê a etiqueta, registra a encomenda e avisa os moradores da unidade.</p>
      {code && <Alert tone="success">Código de pareamento: <strong className="font-mono text-lg tracking-widest">{code}</strong></Alert>}
      <Button loading={busy} onClick={() => run(async () => {
        const r = await rpc('create_device', { p_tenant: t.tenant.id, p_name: `Totem ${devices.length + 1}`, p_concierge: null });
        setCode(r.pairing_code);
        await load();
      })}>Gerar código de pareamento</Button>
      <ul className="divide-y divide-line text-sm">
        {devices.map((d) => (
          <li key={d.id} className="py-2 flex justify-between items-center">
            <span>{d.name} · <Badge tone={d.status === 'active' ? 'success' : d.status === 'revoked' ? 'danger' : 'warning'}>{d.status === 'active' ? 'pareado' : d.status === 'revoked' ? 'revogado' : 'aguardando'}</Badge></span>
            {d.status !== 'revoked' && <Button variant="ghost" onClick={() => run(async () => { await rpc('revoke_device', { p_device: d.id }); await load(); }, 'Totem revogado.')}>Revogar</Button>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
