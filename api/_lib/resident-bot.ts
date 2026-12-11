/**
 * Conversa determinística do morador no WhatsApp (Evolution API). Sem IA.
 * Validação obrigatória por Número + E-mail + Token de 6 dígitos enviado ao e-mail.
 * Todas as operações rodam COMO o morador autenticado (auth.uid() via app.bot_as + RLS).
 */
import { randomBytes } from 'node:crypto';
import { numberedCard, type Card, type Incoming } from './whatsapp-card.js';

interface Svc { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message?: string } | null }> }
export interface BotSession {
  authenticated?: boolean; user?: string; unit?: string; step?: string; until?: number; options?: string[];
  draft?: Record<string, string>; nonce?: string;
}
export type MediaAction =
  | { kind: 'photos'; packageId: string; paths: string[]; ref: string }
  | { kind: 'receipt_pdf'; packageId: string; path: string; protocol: string }
  | { kind: 'visitor_qr'; qr: string; visitorName: string; validUntil: string };

interface Context { tenantId: string; who: string; appUrl: string; slug: string; tenantName: string }
export interface Reply {
  card: Card; options: string[]; session: BotSession;
  submitSignup?: boolean; logout?: boolean; mediaAction?: MediaAction;
}

const START = /^(\/?menu|oi|ol[aá]|bom dia|boa tarde|boa noite|encomendas?|portaria|in[ií]cio|ajuda)$/i;
const MENU = { id: 'rb:m', title: 'Menu principal' };
const EXIT = { id: 'rb:exit', title: 'Encerrar' };
const EMAIL = { id: 'rb:email', title: 'Informar e-mail' };
const clean = (value: unknown) => String(value ?? '').replace(/[*_~`]/g, '').slice(0, 200);
const date = (value: unknown) => value ? new Date(String(value)).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
const nonce = () => randomBytes(8).toString('hex');
const PAGE = 6;
const EVENT_LABEL: Record<string, string> = {
  received: 'Recebida na portaria', stored: 'Guardada', picked_up: 'Retirada',
  rejected_by_resident: 'Recusada pelo morador', devolvida: 'Devolvida', cancelada: 'Cancelada', extraviada: 'Extraviada',
};
const VISITOR_KIND: Record<string, string> = { visita: 'Visita', prestador: 'Prestador', entrega: 'Entrega' };
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const naturalCmp = (a: string, b: string) => collator.compare(a, b);
const PREFIX = /\b(?:apartamento|apto|apt|ap|unidade|un|bloco|bl|torre|tr|quadra|qd|lote|lt|casa|cs|chacara|numero|num|n)\b\.?/g;
const normUnit = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(PREFIX, ' ')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\b0+(\d)/g, '$1').replace(/\s+/g, ' ').trim();
const unitKey = (v: string) => normUnit(v).replace(/\s+/g, '');

function findUnits<T extends { block: string | null; label: string }>(units: T[], q: string): T[] {
  const parts = normUnit(q).split(' ').filter(Boolean);
  if (!parts.length) return [];
  return units.filter((u) => {
    const tokens = new Set([...normUnit(u.block || '').split(' '), ...normUnit(u.label).split(' '), unitKey(u.block || ''), unitKey(u.label)].filter(Boolean));
    return parts.every((p) => tokens.has(p)) || unitKey(q) === unitKey(`${u.block || ''} ${u.label}`);
  });
}

function parseBrPhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (/^[1-9]\d[6-9]\d{7}$/.test(d)) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return /^[1-9]\d9\d{8}$/.test(d) ? `55${d}` : null;
}

export function residentActive(ev: Incoming, s: BotSession, now = Date.now()): boolean {
  return ev.kind !== 'ignored' && ((ev.kind === 'text' && START.test(ev.text.trim()))
    || (ev.kind === 'action' && ev.id.startsWith('rb:')) || (s.until || 0) > now);
}

export async function residentReply(svc: Svc, ctx: Context, ev: Incoming, saved: BotSession): Promise<Reply> {
  let s: BotSession = (saved.until || 0) > Date.now() ? { ...saved, draft: saved.draft && { ...saved.draft } } : {};
  const isLid = ctx.who.startsWith('lid:');
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await svc.rpc(name, { p_tenant: ctx.tenantId, ...args });
    if (error) throw new Error(error.message || 'Operação indisponível.');
    return data;
  };
  const output = (text: string, opts = [MENU, EXIT], patch: Partial<BotSession> = {}): Reply => {
    const { card, ids } = numberedCard(text, opts, opts.length > 3);
    s = { ...s, ...patch, options: ids, until: Date.now() + 30 * 60_000 };
    return { card, options: ids, session: s };
  };
  const startAuthPrompt = () => {
    s = {};
    if (isLid) {
      return output(`*${clean(ctx.tenantName)}*\nPara proteger seus dados, informe primeiro seu *celular cadastrado com DDD* (ex.: 11 99999-0000).`, [EXIT], { step: 'auth_phone' });
    }
    return output(`*${clean(ctx.tenantName)}*\nInforme seu *e-mail cadastrado* (ou o e-mail para solicitar novo cadastro). Vamos validar seu número e enviar um token de 6 dígitos por e-mail. Nunca envie sua senha.`, [EXIT], { step: 'email' });
  };

  let id = ev.kind === 'action' && s.options?.includes(ev.id) ? ev.id : '';
  if (id === 'rb:exit') return { card: { text: 'Atendimento encerrado com segurança. Para começar novamente, envie *menu*.' }, options: [], session: {}, logout: true };
  if (id === 'rb:email' || (!s.authenticated && !s.step)) return startAuthPrompt();
  if (ev.kind === 'text' && START.test(ev.text.trim()) && !s.authenticated) return startAuthPrompt();
  const text = ev.kind === 'text' ? ev.text.trim() : '';

  if (!s.authenticated) {
    if (s.step === 'auth_phone') {
      const ph = parseBrPhone(text);
      if (!ph) return output('Informe seu celular com DDD, por exemplo: 11 99999-0000.', [EXIT], { step: 'auth_phone' });
      return output('Celular anotado. Agora informe seu *e-mail cadastrado* para receber o token de 6 dígitos.', [EMAIL, EXIT], { step: 'email', draft: { auth_phone: ph } });
    }
    if (s.step === 'email') {
      if (!text || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) || text.length > 254) {
        return output('Digite um e-mail válido, por exemplo: nome@exemplo.com.br.', [EXIT]);
      }
      const startArgs: Record<string, unknown> = { p_who: ctx.who, p_email: text };
      if (isLid && s.draft?.auth_phone) startArgs.p_phone = s.draft.auth_phone;
      const r = await rpc('resident_bot_email_start', startArgs);
      if (!r?.sent) {
        if (r?.reason === 'limit') return output('Limite de códigos atingido. Aguarde alguns minutos para tentar novamente.', [EMAIL, EXIT]);
        if (r?.reason === 'phone_mismatch') {
          return output('Este número de WhatsApp e o e-mail informado não pertencem ao mesmo cadastro neste condomínio. Use o WhatsApp e o e-mail cadastrados na sua conta.', [EMAIL, EXIT]);
        }
        if (r?.reason === 'phone_required') return startAuthPrompt();
        return output('Não foi possível enviar o código. Confira seu e-mail e tente novamente.', [EMAIL, EXIT]);
      }
      return output('Token enviado ao seu e-mail! Digite aqui os *6 dígitos* recebidos (válido por 10 minutos; confira também o spam).', [EMAIL, EXIT], { step: 'code' });
    }
    if (s.step === 'code') {
      if (!/^\d{6}$/.test(text)) return output('Digite o token de 6 dígitos recebido por e-mail.', [EMAIL, EXIT]);
      const r = await rpc('resident_bot_email_verify', { p_who: ctx.who, p_code: text });
      if (!r?.ok) {
        if (r?.reason === 'phone_mismatch') {
          return output('O número deste WhatsApp não confere com o cadastro deste e-mail. Use o número cadastrado na sua conta.', [EMAIL, EXIT]);
        }
        return output('Token inválido, expirado ou com tentativas esgotadas. Confira o e-mail ou solicite um novo código.', [EMAIL, EXIT]);
      }
      if (r.status === 'pending') return output(`Sua solicitação aguarda aprovação da administração do ${clean(ctx.tenantName)}. Você receberá o resultado por e-mail e WhatsApp.`, [EMAIL, EXIT], { step: 'pending' });
      if (r.status !== 'linked') return output('E-mail confirmado. Vamos solicitar seu cadastro neste condomínio. Digite seu nome completo.', [EMAIL, EXIT], { step: 'signup_name', draft: s.draft?.auth_phone ? { phone: s.draft.auth_phone } : {} });
      s = { ...s, authenticated: true, step: undefined, draft: undefined };
      id = 'rb:m';
    }
    if (!s.authenticated) {
      const draft = s.draft || {};
      if (s.step === 'signup_name') {
        if (!/^\S+\s+\S+/.test(text) || text.length > 120) return output('Informe nome e sobrenome (até 120 caracteres).', [EMAIL, EXIT]);
        s.draft = { ...draft, name: text };
        if (/^55\d{10,11}$/.test(ctx.who)) s.draft.phone = ctx.who;
        else if (!s.draft.phone) return output('Digite seu celular com DDD para o cadastro.', [EMAIL, EXIT], { step: 'signup_phone' });
      } else if (s.step === 'signup_phone') {
        const ph = parseBrPhone(text);
        if (!ph) return output('Informe DDD + celular, por exemplo: 11 99999-0000.', [EMAIL, EXIT]);
        s.draft = { ...draft, phone: ph };
      } else if (s.step === 'pending') return output('Cadastro aguardando aprovação. Para consultar novamente, informe seu e-mail.', [EMAIL, EXIT]);
      const info = await rpc('resident_bot_signup_info');
      if (!info?.term?.hash) return output(`Cadastro indisponível agora. Use o portal: ${ctx.appUrl}/c/${ctx.slug}`, [EMAIL, EXIT]);
      const units: { block: string | null; label: string }[] = (info.units?.units || []).filter((u: any) => u.label)
        .sort((a: any, b: any) => naturalCmp(a.block || '', b.block || '') || naturalCmp(a.label, b.label));
      const blocks = [...new Set(units.map((u) => u.block || ''))].sort(naturalCmp);
      const hasBlocks = blocks.some(Boolean);
      const example = () => { const u = units[Math.min(units.length - 1, 1)]; return u ? `${u.block ? `${u.block} ` : ''}${u.label}` : '8A 12'; };
      const blockPage = (page = 0, prefix = '') => {
        const pages = Math.max(1, Math.ceil(blocks.length / PAGE));
        const opts = blocks.slice(page * PAGE, page * PAGE + PAGE).map((b, i) => ({ id: `rb:sb:${page * PAGE + i}`, title: b || 'Sem bloco' }));
        if (page > 0) opts.push({ id: `rb:bp:${page - 1}`, title: 'Anterior' });
        if (page + 1 < pages) opts.push({ id: `rb:bp:${page + 1}`, title: 'Próximos' });
        return output(`${prefix}Selecione seu bloco, torre, quadra ou rua (${blocks.length} no condomínio · página ${page + 1} de ${pages}).\nOu digite bloco e unidade, por exemplo: ${example()}`,
          [...opts, EXIT], { step: 'signup_block' });
      };
      const unitPage = (page = 0, prefix = '') => {
        const choices = units.filter((u) => (u.block || '') === (s.draft?.block || ''));
        const pages = Math.max(1, Math.ceil(choices.length / PAGE));
        const opts = choices.slice(page * PAGE, page * PAGE + PAGE).map((u, i) => ({ id: `rb:su:${page * PAGE + i}`, title: u.label }));
        if (page > 0) opts.push({ id: `rb:up:${page - 1}`, title: 'Anterior' });
        if (page + 1 < pages) opts.push({ id: `rb:up:${page + 1}`, title: 'Próximas' });
        if (hasBlocks) opts.push({ id: 'rb:bp:0', title: 'Trocar bloco' });
        return output(`${prefix}${s.draft?.block ? `Bloco ${clean(s.draft.block)}: ` : ''}selecione seu apartamento, casa ou lote (${choices.length} unidades · página ${page + 1} de ${pages}).\nOu digite o número da unidade.`,
          [...opts, EXIT], { step: 'signup_unit' });
      };
      const review = (unit: { block: string | null; label: string }) => {
        const n = nonce();
        const cur = s.draft || {};
        return output(`Confira seu cadastro:\nNome: ${clean(cur.name)}\nCelular: ${clean(cur.phone)}\nUnidade: ${clean(unit.block)} ${clean(unit.label)}\n\nLeia o termo de dados (versão ${clean(info.term.version)}):\n${ctx.appUrl}/c/${ctx.slug}/termo-dados\n\nAo tocar em Aceitar e solicitar, você confirma os dados e o aceite do termo. O síndico precisa aprovar seu acesso.`,
          [{ id: `rb:accept:${n}`, title: 'Aceitar e solicitar' }, { id: 'rb:bp:0', title: 'Trocar unidade' }, EXIT],
          { step: 'signup_term', nonce: n, draft: { name: cur.name, phone: cur.phone, block: unit.block || '', unit: unit.label, privacy_hash: info.term.hash } });
      };
      if (text && (s.step === 'signup_block' || s.step === 'signup_unit')) {
        const inBlock = s.step === 'signup_unit' ? units.filter((u) => (u.block || '') === (draft.block || '')) : units;
        const found = findUnits(inBlock, text);
        if (found.length === 1) return review(found[0]);
        const blockHit = s.step === 'signup_block' ? blocks.find((b) => b && unitKey(b) === unitKey(text)) : undefined;
        if (blockHit) { s.draft = { ...draft, block: blockHit }; return unitPage(); }
        if (found.length > 1) {
          s.draft = { ...draft, matches: JSON.stringify(found.slice(0, PAGE)) };
          return output(`Encontrei ${found.length} unidades para "${clean(text)}". Selecione a sua:`,
            [...found.slice(0, PAGE).map((u, i) => ({ id: `rb:sm:${i}`, title: `${u.block ? `${u.block} · ` : ''}${u.label}` })), { id: 'rb:bp:0', title: 'Ver blocos' }, EXIT],
            { step: s.step });
        }
        const msg = `Não encontrei "${clean(text)}" entre as unidades cadastradas pelo condomínio. Confira e tente de novo.\n\n`;
        return s.step === 'signup_unit' ? unitPage(0, msg) : blockPage(0, msg);
      }
      if (id.startsWith('rb:sm:') && draft.matches) {
        const m = (JSON.parse(draft.matches) as { block: string | null; label: string }[])[Number(id.slice(6))];
        const unit = m && units.find((u) => (u.block || '') === (m.block || '') && u.label === m.label);
        if (unit) return review(unit);
      }
      if (id.startsWith('rb:accept:') && s.step === 'signup_term' && id === `rb:accept:${s.nonce}`) {
        if (draft.privacy_hash !== info.term.hash) return output('O termo foi atualizado. Reinicie o cadastro para ler e aceitar a versão vigente.', [EMAIL, EXIT]);
        return { ...output('Solicitação em processamento.', [EXIT]), submitSignup: true };
      }
      if (id.startsWith('rb:sb:') && s.step === 'signup_block') {
        const selected = blocks[Number(id.slice(6))];
        if (selected !== undefined) { s.draft = { ...draft, block: selected }; return unitPage(); }
      }
      if (id.startsWith('rb:su:') && s.step === 'signup_unit') {
        const unit = units.filter((u) => (u.block || '') === (draft.block || ''))[Number(id.slice(6))];
        if (unit) return review(unit);
      }
      if (id.startsWith('rb:bp:')) return hasBlocks ? blockPage(Number(id.slice(6))) : (s.draft = { ...draft, block: '' }, unitPage());
      if (id.startsWith('rb:up:') && s.step === 'signup_unit') return unitPage(Number(id.slice(6)));
      if (s.step === 'signup_term') return output('Leia o termo e use o botão de aceite apresentado.', [{ id: `rb:accept:${s.nonce}`, title: 'Aceitar e solicitar' }, { id: 'rb:bp:0', title: 'Trocar unidade' }, EXIT]);
      if (!units.length) return output(`Nenhuma unidade disponível para seleção. Solicite pelo portal: ${ctx.appUrl}/c/${ctx.slug}`, [EMAIL, EXIT]);
      if (!hasBlocks) { s.draft = { ...s.draft, block: '' }; return unitPage(); }
      return s.step === 'signup_unit' ? unitPage() : blockPage();
    }
  }

  // Revalida no banco a cada mensagem: número + e-mail + token recente + vínculo ativo.
  const resolved = await rpc('resident_bot_resolve', { p_who: ctx.who });
  const links = resolved?.links || [];
  const link = resolved?.verified_user_id ? links.find((l: any) => l.user_id === resolved.verified_user_id) : null;
  if (!link) return startAuthPrompt();
  s.user = link.user_id;
  const units: { id: string; label: string }[] = link.units || [];
  if (!units.some((u) => u.id === s.unit)) s.unit = units.length === 1 ? units[0].id : undefined;
  const visitorsEnabled = Boolean(resolved?.visitors_enabled);
  const unreadCount = Number(resolved?.unread_notifications || 0);
  const call = (action: string, args: Record<string, unknown> = {}) => rpc('resident_bot_call', { p_who: ctx.who, p_user: s.user, p_action: action, p_args: { unit: s.unit, ...args } });

  const menu = (prefix = '') => {
    const items = [
      { id: 'rb:w:0', title: 'Encomendas aguardando' },
      { id: 'rb:h:0', title: 'Histórico e comprovantes' },
      { id: 'rb:n:0', title: unreadCount > 0 ? `Comunicados (${unreadCount > 99 ? '99+' : unreadCount})` : 'Comunicados e avisos' },
      { id: 'rb:k:0', title: 'Palavras-chave' },
      { id: 'rb:kn', title: 'Nova palavra-chave' },
      ...(visitorsEnabled ? [{ id: 'rb:v:0', title: 'Visitantes e convites' }] : []),
      ...(units.length > 1 ? [{ id: 'rb:u:0', title: 'Selecionar unidade' }] : []),
      { id: 'rb:a', title: 'Minha conta e avisos' },
      EXIT,
    ];
    return output(`${prefix ? `${prefix}\n\n` : ''}*${clean(ctx.tenantName)}*\nOlá, ${clean(link.name)}.\n${clean(units.find((u) => u.id === s.unit)?.label || 'Todas as suas unidades')}\nEscolha uma opção:`,
      items, { step: undefined, draft: undefined, nonce: undefined });
  };

  if (id === 'rb:m' || (ev.kind === 'text' && START.test(text))) return menu();

  // Confirmações de escrita (nonce único por proposta).
  if (id.startsWith('rb:confirm:') && s.draft && id === `rb:confirm:${s.nonce}`) {
    const d = s.draft;
    if (d.action === 'keyword_save') {
      await call('keyword_save', { unit: d.unit, keyword: d.keyword });
      return menu('Palavra-chave registrada! Já está disponível para a portaria e o totem.');
    }
    if (d.action === 'reject') {
      await call('reject', { id: d.id, reason: d.reason, note: d.note });
      return menu('Recusa registrada. A portaria foi avisada.');
    }
    if (d.action === 'keyword_cancel') {
      await call('keyword_cancel', { id: d.id });
      return menu('Palavra-chave cancelada.');
    }
    if (d.action === 'profile_name') {
      await call('profile_name', { name: d.name });
      return menu(`Nome atualizado para ${clean(d.name)}.`);
    }
    if (d.action === 'profile_notify') {
      await call('profile_notify', { channel: d.channel });
      return menu(`Preferência de aviso por ${d.channel === 'whatsapp' ? 'WhatsApp' : 'e-mail'} atualizada.`);
    }
    if (d.action === 'contact_add') {
      await call('contact_add', { unit: d.unit, name: d.name, phone: d.phone || '', email: d.email || '' });
      return menu(`Contato ${clean(d.name)} adicionado na sua unidade.`);
    }
    if (d.action === 'contact_remove') {
      await call('contact_remove', { id: d.id });
      return menu('Contato removido da unidade.');
    }
    if (d.action === 'visitor_create') {
      const created = await call('visitor_create', { unit: d.unit, name: d.name, kind: d.kind, doc: d.doc || '' });
      const rep = menu(`Convite criado para *${clean(d.name)}* (${VISITOR_KIND[d.kind] || 'Visita'}).\nVálido até: ${date(created?.valid_until)}.\nEnviando o QR Code do convite a seguir.`);
      if (created?.qr) rep.mediaAction = { kind: 'visitor_qr', qr: String(created.qr), visitorName: d.name, validUntil: date(created.valid_until) };
      return rep;
    }
    if (d.action === 'visitor_revoke') {
      await call('visitor_revoke', { id: d.id });
      return menu('Convite cancelado.');
    }
    return menu();
  }

  const confirm = (summary: string, draft: Record<string, string>) => {
    const n = nonce();
    return output(`${summary}\n\nConfirma esta ação?`, [{ id: `rb:confirm:${n}`, title: 'Confirmar' }, MENU, EXIT], { step: 'confirm', draft, nonce: n });
  };

  // Entradas de texto livre das etapas autenticadas
  if (s.step === 'kw_word' && text) {
    if (text.length < 2 || text.length > 60) return output('Informe uma palavra-chave de 2 a 60 caracteres.', [MENU, EXIT]);
    return confirm(`Cadastrar palavra-chave: *${clean(text)}*\nUnidade: ${clean(units.find((u) => u.id === s.unit)?.label)}`, { action: 'keyword_save', keyword: text, unit: s.unit! });
  }
  if (s.step === 'reject_note' && text && s.draft?.id) {
    if (text.length < 3 || text.length > 300) return output('Descreva o motivo em 3 a 300 caracteres.', [MENU, EXIT]);
    return confirm(`Recusar encomenda: ${clean(s.draft.ref)}\nMotivo: ${clean(text)}`, { ...s.draft, action: 'reject', reason: 'other', note: text });
  }
  if (s.step === 'hist_search' && text) {
    const q = text.slice(0, 60);
    const rows = await call('history', { search: q, limit: 20 });
    return listPage(rows || [], 0, 'rb:h', (p) => `rb:p:${p.id}`, (p) => `${p.carrier} · ${p.ref}`,
      (rows || []).length ? `Resultados para "${clean(q)}":` : `Nenhuma encomenda encontrada para "${clean(q)}".`);
  }
  if (s.step === 'edit_name' && text) {
    if (text.length < 2 || text.length > 120) return output('Informe seu nome (2 a 120 caracteres).', [MENU, EXIT]);
    return confirm(`Alterar seu nome para: *${clean(text)}*`, { action: 'profile_name', name: text });
  }
  if (s.step === 'contact_name' && text) {
    if (text.length < 2 || text.length > 120) return output('Informe o nome do familiar/morador (2 a 120 caracteres).', [MENU, EXIT]);
    return output(`Digite o celular com DDD ou o e-mail de *${clean(text)}* para receber avisos da unidade:`, [MENU, EXIT],
      { step: 'contact_dest', draft: { ...s.draft, name: text } });
  }
  if (s.step === 'contact_dest' && text && s.draft?.name) {
    const isMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
    const ph = !isMail ? parseBrPhone(text) : null;
    if (!isMail && !ph) return output('Informe um celular válido com DDD (ex.: 11 99999-0000) ou um e-mail válido.', [MENU, EXIT]);
    return confirm(`Adicionar contato na unidade ${clean(units.find((u) => u.id === s.draft!.unit)?.label)}:\nNome: ${clean(s.draft.name)}\n${isMail ? `E-mail: ${clean(text.toLowerCase())}` : `WhatsApp: ${clean(ph)}`}`,
      { action: 'contact_add', unit: s.draft.unit, name: s.draft.name, phone: ph || '', email: isMail ? text.toLowerCase() : '' });
  }
  if (s.step === 'visitor_name' && text && s.draft?.kind && s.draft?.unit) {
    if (text.length < 2 || text.length > 120) return output('Informe o nome do visitante (2 a 120 caracteres).', [MENU, EXIT]);
    return confirm(`Criar convite com QR Code:\nVisitante: *${clean(text)}*\nTipo: ${VISITOR_KIND[s.draft.kind] || 'Visita'}\nUnidade: ${clean(units.find((u) => u.id === s.draft!.unit)?.label)}`,
      { action: 'visitor_create', unit: s.draft.unit, kind: s.draft.kind, name: text });
  }

  function listPage(rows: any[], current: number, route: string, rowId: (r: any) => string, label: (r: any) => string, title: string, extra: { id: string; title: string }[] = []) {
    const opts = rows.slice(current * 6, current * 6 + 6).map((r) => ({ id: rowId(r), title: label(r).slice(0, 24) }));
    if (current > 0) opts.push({ id: `${route}:${current - 1}`, title: 'Anterior' });
    if ((current + 1) * 6 < rows.length) opts.push({ id: `${route}:${current + 1}`, title: 'Próximos' });
    for (const x of extra) if (opts.length < 9) opts.push(x);
    return output(title, [...opts, MENU], { step: undefined, draft: undefined });
  }

  // Unidades
  if (id.startsWith('rb:u:')) return listPage(units, Number(id.slice(5)), 'rb:u', (u) => `rb:us:${u.id}`, (u) => u.label, 'Selecione sua unidade:');
  if (id.startsWith('rb:us:')) { if (units.some((u) => u.id === id.slice(6))) s.unit = id.slice(6); return menu(); }

  // Encomendas aguardando e histórico
  if (id.startsWith('rb:w:')) {
    const home = await call('home');
    const rows = (home.waiting || []).filter((p: any) => !p.rejected_at);
    return listPage(rows, Number(id.slice(5)), 'rb:w', (p) => `rb:p:${p.id}`, (p) => `${p.carrier} · ${p.ref}`,
      rows.length ? `Você tem ${rows.length} encomenda(s) aguardando retirada:` : 'Nenhuma encomenda aguardando retirada.');
  }
  if (id === 'rb:hs') {
    return output('Digite a transportadora, código de rastreio ou protocolo para buscar no seu histórico:', [MENU, EXIT], { step: 'hist_search' });
  }
  if (id.startsWith('rb:h:')) {
    const rows = await call('history', { limit: 30 });
    return listPage(rows || [], Number(id.slice(5)), 'rb:h', (p) => `rb:p:${p.id}`, (p) => `${p.carrier} · ${p.ref}`,
      (rows || []).length ? 'Suas encomendas finalizadas (toque para detalhes ou comprovante PDF):' : 'Ainda não há encomendas retiradas ou encerradas.',
      [{ id: 'rb:hs', title: 'Buscar no histórico' }]);
  }
  if (id.startsWith('rb:p:')) {
    const p = await call('package', { id: id.slice(5) });
    const waiting = ['RECEBIDA', 'ARMAZENADA'].includes(p.status) && !p.rejected_at;
    const unitTxt = [p.unit_block, p.unit_label].filter(Boolean).join(' ') || 'Sua unidade';
    const tl = Array.isArray(p.timeline) && p.timeline.length
      ? `\nHistórico:\n${p.timeline.slice(-4).map((e: any) => `• ${EVENT_LABEL[e.kind] || clean(e.kind)}: ${date(e.at)}`).join('\n')}`
      : '';
    const detail = `*Encomenda ${clean(p.ref)}*\nUnidade: ${clean(unitTxt)}${p.recipient_name ? `\nDestinatário: ${clean(p.recipient_name)}` : ''}\nTransportadora: ${clean(p.carrier)}\nRastreio: ${clean(p.tracking_code || 'Não informado')}${p.concierge_name ? `\nLocal: ${clean(p.concierge_name)}` : ''}\nSituação: ${clean(p.rejected_at ? 'Recusada pelo morador' : p.status)}\nRecebida: ${date(p.received_at)}${p.picked_up_by_name ? `\nRetirada por: ${clean(p.picked_up_by_name)} (${date(p.picked_up_at)})` : ''}${p.receipt?.protocol ? `\nProtocolo: ${clean(p.receipt.protocol)}` : ''}${tl}`;
    const opts: { id: string; title: string }[] = [];
    if (waiting) {
      opts.push({ id: `rb:q:${p.id}`, title: 'QR de retirada' });
      opts.push({ id: `rb:ph:${p.id}`, title: 'Foto da etiqueta' });
      opts.push({ id: `rb:r:${p.id}`, title: 'Recusar encomenda' });
    } else {
      if (p.status === 'RETIRADA') opts.push({ id: `rb:pdf:${p.id}`, title: 'Comprovante PDF' });
      opts.push({ id: `rb:ph:${p.id}`, title: 'Foto da etiqueta' });
    }
    opts.push(MENU);
    return output(detail, opts);
  }
  if (id.startsWith('rb:q:')) {
    const r = await call('qr', { id: id.slice(5) });
    return output(`Abra o link pessoal para exibir seu QR de retirada na portaria:\n${ctx.appUrl}/qr?c=${encodeURIComponent(r.link)}\n\nO link abre uma única vez. Não compartilhe. Se precisar, gere outro pelo menu.`, [MENU, EXIT]);
  }
  if (id.startsWith('rb:ph:')) {
    const packageId = id.slice(6);
    const p = await call('package', { id: packageId });
    const waiting = ['RECEBIDA', 'ARMAZENADA'].includes(p.status) && !p.rejected_at;
    const nextOpts = waiting
      ? [{ id: `rb:q:${packageId}`, title: 'QR de retirada' }, { id: `rb:r:${packageId}`, title: 'Recusar encomenda' }, MENU]
      : p.status === 'RETIRADA'
        ? [{ id: `rb:pdf:${packageId}`, title: 'Comprovante PDF' }, { id: `rb:p:${packageId}`, title: 'Voltar à encomenda' }, MENU]
        : [{ id: `rb:p:${packageId}`, title: 'Voltar à encomenda' }, MENU];
    const paths: string[] = (await call('photos', { id: packageId })) || [];
    if (!paths.length) return output(`A encomenda ${clean(p.ref)} não possui foto de etiqueta cadastrada.`, nextOpts);
    const rep = output(`Enviando ${paths.length} foto(s) da encomenda ${clean(p.ref)}…`, nextOpts);
    rep.mediaAction = { kind: 'photos', packageId, paths, ref: String(p.ref || '') };
    return rep;
  }
  if (id.startsWith('rb:pdf:')) {
    const packageId = id.slice(7);
    const pdf = await call('receipt_pdf', { id: packageId });
    if (!pdf || pdf.status !== 'ready' || !pdf.path) {
      return output('O comprovante em PDF ainda está sendo gerado. Tente novamente em instantes.', [{ id: `rb:p:${packageId}`, title: 'Voltar à encomenda' }, MENU]);
    }
    const rep = output(`Enviando o comprovante oficial (${clean(pdf.protocol)}) em PDF…`, [{ id: `rb:p:${packageId}`, title: 'Voltar à encomenda' }, MENU]);
    rep.mediaAction = { kind: 'receipt_pdf', packageId, path: String(pdf.path), protocol: String(pdf.protocol || 'comprovante') };
    return rep;
  }
  if (id.startsWith('rb:r:')) {
    const p = await call('package', { id: id.slice(5) });
    return output(`Qual o motivo da recusa da encomenda ${clean(p.ref)}?`, [
      { id: `rb:rr:${p.id}:wrong_unit`, title: 'Não é da minha unidade' },
      { id: `rb:rr:${p.id}:cancelled`, title: 'Compra cancelada' },
      { id: `rb:rr:${p.id}:other`, title: 'Outro motivo' }, MENU]);
  }
  if (id.startsWith('rb:rr:')) {
    const [, , packageId, reason] = id.split(':');
    const p = await call('package', { id: packageId });
    const draft = { action: 'reject', id: packageId, ref: String(p.ref), reason };
    if (reason === 'other') return output('Descreva o motivo da recusa (3 a 300 caracteres).', [MENU, EXIT], { step: 'reject_note', draft });
    return confirm(`Recusar encomenda ${clean(p.ref)}\nMotivo: ${reason === 'wrong_unit' ? 'Não é da minha unidade' : 'Compra cancelada'}`, draft);
  }

  // Palavras-chave
  if (id === 'rb:kn') {
    if (!s.unit) return output('Selecione primeiro a unidade da entrega.', [{ id: 'rb:u:0', title: 'Selecionar unidade' }, MENU]);
    return output('Digite a palavra-chave de entrega (2 a 60 caracteres). Ela ficará disponível para a portaria e o totem após sua confirmação.', [MENU, EXIT], { step: 'kw_word', draft: undefined });
  }
  if (id.startsWith('rb:k:')) {
    const rows = (await call('keywords') || []).filter((k: any) => !s.unit || k.unit_id === s.unit);
    return listPage(rows, Number(id.slice(5)), 'rb:k', (k) => `rb:kd:${k.id}`, (k) => `${k.keyword} · ${k.status}`,
      rows.length ? 'Suas palavras-chave:' : 'Nenhuma palavra-chave. Use Nova palavra-chave no menu.', [{ id: 'rb:kn', title: 'Nova palavra-chave' }]);
  }
  if (id.startsWith('rb:kd:') || id.startsWith('rb:kc:')) {
    const k = (await call('keywords') || []).find((x: any) => x.id === id.slice(6));
    if (!k) return menu('Palavra-chave indisponível.');
    if (id.startsWith('rb:kc:')) return confirm(`Cancelar palavra-chave: *${clean(k.keyword)}*`, { action: 'keyword_cancel', id: k.id });
    return output(`Palavra-chave: *${clean(k.keyword)}*\nSituação: ${clean(k.status)}`, k.status === 'active' ? [{ id: `rb:kc:${k.id}`, title: 'Cancelar palavra-chave' }, MENU] : [MENU, EXIT]);
  }

  // Comunicados e notificações
  if (id === 'rb:nra') {
    const r = await call('notifications_read', {});
    return menu(`${Number(r?.marked || 0)} aviso(s) marcado(s) como lido(s).`);
  }
  if (id.startsWith('rb:n:')) {
    const data = await call('notifications', { unread: false });
    const rows: any[] = data?.items || [];
    const unread = Number(data?.unread || 0);
    return listPage(rows, Number(id.slice(5)), 'rb:n', (n) => `rb:nd:${n.id}`, (n) => `${n.read_at ? '' : '• '}${n.title}`,
      rows.length ? `Comunicados e avisos (${unread} não lido(s)):` : 'Nenhum comunicado ou notificação até o momento.',
      unread > 0 ? [{ id: 'rb:nra', title: 'Marcar todos lidos' }] : []);
  }
  if (id.startsWith('rb:nd:')) {
    const notifId = id.slice(6);
    const data = await call('notifications', { unread: false });
    const n = (data?.items || []).find((x: any) => x.id === notifId);
    if (!n) return menu('Aviso não encontrado.');
    if (!n.read_at) await call('notifications_read', { id: notifId });
    const opts: { id: string; title: string }[] = [];
    if (n.package_id && n.package_status) opts.push({ id: `rb:p:${n.package_id}`, title: 'Abrir encomenda' });
    opts.push({ id: 'rb:n:0', title: 'Outros avisos' }, MENU);
    return output(`*${clean(n.title)}*\n${date(n.created_at)}\n\n${String(n.body || '').slice(0, 2800)}`, opts);
  }

  // Visitantes e convites
  if (id.startsWith('rb:v:')) {
    if (!visitorsEnabled) return menu('O módulo de visitantes não está habilitado neste condomínio.');
    const data = await call('visitors');
    const passes: any[] = data?.passes || [];
    return listPage(passes, Number(id.slice(5)), 'rb:v', (p) => `rb:vd:${p.id}`, (p) => `${p.visitor_name} · ${p.status === 'active' ? 'Ativo' : p.status}`,
      passes.length ? 'Seus convites de visitantes (toque para detalhes ou cancelar):' : 'Nenhum convite criado ainda.',
      [{ id: 'rb:vn', title: 'Novo convite com QR' }]);
  }
  if (id === 'rb:vn') {
    if (!visitorsEnabled) return menu('O módulo de visitantes não está habilitado neste condomínio.');
    if (!s.unit) return output('Selecione primeiro a unidade para o convite.', [{ id: 'rb:u:0', title: 'Selecionar unidade' }, MENU]);
    return output('Qual o tipo de entrada?', [
      { id: 'rb:vk:visita', title: 'Visita' },
      { id: 'rb:vk:prestador', title: 'Prestador de serviço' },
      { id: 'rb:vk:entrega', title: 'Entrega' }, MENU]);
  }
  if (id.startsWith('rb:vk:')) {
    const kind = id.slice(6);
    if (!['visita', 'prestador', 'entrega'].includes(kind) || !s.unit) return menu();
    return output(`Digite o *nome completo* do visitante (${VISITOR_KIND[kind]}):`, [MENU, EXIT], { step: 'visitor_name', draft: { unit: s.unit, kind } });
  }
  if (id.startsWith('rb:vd:') || id.startsWith('rb:vc:')) {
    const passId = id.slice(6);
    const data = await call('visitors');
    const p = (data?.passes || []).find((x: any) => x.id === passId);
    if (!p) return menu('Convite não encontrado.');
    if (id.startsWith('rb:vc:')) return confirm(`Cancelar convite de *${clean(p.visitor_name)}*?`, { action: 'visitor_revoke', id: p.id });
    return output(`*Convite: ${clean(p.visitor_name)}*\nUnidade: ${clean(p.unit)}\nTipo: ${VISITOR_KIND[p.kind] || clean(p.kind)}\nValidade: ${date(p.valid_from)} até ${date(p.valid_until)}\nUsos: ${p.uses}/${p.max_uses}\nSituação: ${clean(p.status)}`,
      p.status === 'active' ? [{ id: `rb:vc:${p.id}`, title: 'Cancelar convite' }, { id: 'rb:v:0', title: 'Voltar aos convites' }, MENU] : [{ id: 'rb:v:0', title: 'Voltar aos convites' }, MENU]);
  }

  // Minha conta, preferências de aviso e contatos da unidade
  if (id === 'rb:a') {
    const prof = await call('profile');
    const mine = (prof?.contacts || []).find((c: any) => c.mine);
    const others = (prof?.contacts || []).filter((c: any) => !c.mine);
    const waOn = Boolean(mine?.notify_whatsapp);
    const emOn = Boolean(mine?.notify_email);
    const summary = `*Minha conta — ${clean(ctx.tenantName)}*\nNome: ${clean(prof?.full_name || link.name)}\nE-mail: ${clean(prof?.email)}\nUnidade(s): ${units.map((u) => clean(u.label)).join(', ')}\nAvisos WhatsApp: ${waOn ? 'Ativados' : 'Desativados'}\nAvisos E-mail: ${emOn ? 'Ativados' : 'Desativados'}${others.length ? `\nOutros contatos na unidade: ${others.map((o: any) => clean(o.name)).join(', ')}` : ''}${prof?.portaria_contact ? `\nContato da portaria: ${clean(prof.portaria_contact)}` : ''}`;
    const opts: { id: string; title: string }[] = [
      { id: 'rb:aw', title: waOn ? 'Desligar WhatsApp' : 'Ligar WhatsApp' },
      { id: 'rb:ae', title: emOn ? 'Desligar E-mail' : 'Ligar E-mail' },
      { id: 'rb:an', title: 'Editar meu nome' },
      { id: 'rb:ca', title: 'Adicionar contato' },
    ];
    if (others.some((o: any) => o.editable)) opts.push({ id: 'rb:cr:0', title: 'Remover contato' });
    opts.push(MENU, EXIT);
    return output(summary, opts);
  }
  if (id === 'rb:aw') return confirm('Alterar recebimento de avisos de encomenda por *WhatsApp* na sua conta?', { action: 'profile_notify', channel: 'whatsapp' });
  if (id === 'rb:ae') return confirm('Alterar recebimento de avisos de encomenda por *E-mail* na sua conta?', { action: 'profile_notify', channel: 'email' });
  if (id === 'rb:an') return output('Digite como seu nome deve aparecer no cadastro (2 a 120 caracteres):', [MENU, EXIT], { step: 'edit_name' });
  if (id === 'rb:ca') {
    if (!s.unit) return output('Selecione primeiro a unidade.', [{ id: 'rb:u:0', title: 'Selecionar unidade' }, MENU]);
    return output('Digite o nome completo da pessoa da sua unidade que também receberá avisos:', [MENU, EXIT], { step: 'contact_name', draft: { unit: s.unit } });
  }
  if (id.startsWith('rb:cr:')) {
    const prof = await call('profile');
    const removable = (prof?.contacts || []).filter((c: any) => !c.mine && c.editable);
    return listPage(removable, Number(id.slice(6)), 'rb:cr', (c) => `rb:crd:${c.id}`, (c) => c.name,
      removable.length ? 'Selecione o contato adicional para remover:' : 'Nenhum contato adicional removível.');
  }
  if (id.startsWith('rb:crd:')) {
    const cid = id.slice(7);
    const prof = await call('profile');
    const c = (prof?.contacts || []).find((x: any) => x.id === cid && !x.mine && x.editable);
    if (!c) return menu('Contato não encontrado.');
    return confirm(`Remover o contato adicional *${clean(c.name)}* da sua unidade?`, { action: 'contact_remove', id: cid });
  }

  return menu();
}
