/**
 * Leitor de iCalendar (RFC 5545) só de leitura, sem rede e sem dependência. Serve ao navegador (arquivo enviado) e à rotina do
 * servidor (fonte autorizada). Devolve só o necessário: nunca descrição, endereço de reserva, local ou anexo.
 * O que não é entendido com segurança vira problema apontado; nunca é adivinhado.
 */
export interface IcalPerson { name: string; declined: boolean }
export interface IcalEvent {
  uid: string; /** Ocorrência da série (início original). Vazio em evento único ou na série inteira. */ rid: string; seq: number; stamp: string | null;
  status: 'confirmado' | 'tentativo' | 'cancelado'; title: string; all_day: boolean; /** ISO em UTC, ou AAAA-MM-DD no dia inteiro (fim exclusivo). */ start: string; end: string;
  people: IcalPerson[]; host: string; repeats: boolean;
}
export interface IcalResult { events: IcalEvent[]; problems: string[]; truncated: boolean }
export interface IcalOptions { /** Fuso do condomínio: vale para horário flutuante. */ tz: string; maxBytes?: number; maxEvents?: number; maxOccurrences?: number; now?: number }
export class IcalError extends Error {}

const DAY = 864e5, MAX_LINES = 20000, MAX_LINE = 20000, MAX_STEPS = 20000, HORIZON = 400 * DAY;
/** Nomes do Windows que aparecem em arquivos do Outlook para o Brasil e vizinhos. */
const WINDOWS: Record<string, string> = { 'E. South America Standard Time': 'America/Sao_Paulo', 'SA Eastern Standard Time': 'America/Fortaleza', 'Bahia Standard Time': 'America/Bahia', 'Central Brazilian Standard Time': 'America/Cuiaba', 'SA Western Standard Time': 'America/Manaus', 'SA Pacific Standard Time': 'America/Rio_Branco', 'Tocantins Standard Time': 'America/Araguaina', 'Argentina Standard Time': 'America/Buenos_Aires', 'GMT Standard Time': 'Europe/London', 'Eastern Standard Time': 'America/New_York', UTC: 'UTC' };

/** Bytes do arquivo -> texto. Desfaz a dobra antes de decodificar: a dobra pode cair no meio de uma letra acentuada. */
export function decodeIcs(bytes: Uint8Array, maxBytes = 262144): string {
  if (bytes.length > maxBytes) throw new IcalError(`Arquivo acima de ${Math.round(maxBytes / 1024)} KB.`);
  const out = new Uint8Array(bytes.length); let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    const cr = bytes[i] === 13 && bytes[i + 1] === 10 ? 2 : bytes[i] === 10 ? 1 : 0;
    if (cr && (bytes[i + cr] === 32 || bytes[i + cr] === 9)) { i += cr; continue; }
    out[n++] = bytes[i];
  }
  return new TextDecoder('utf-8').decode(out.subarray(0, n));
}

interface Prop { name: string; params: Record<string, string>; value: string }
function parseLine(line: string): Prop | null {
  // O primeiro ":" fora de aspas separa valor; ";" fora de aspas separa parâmetros.
  let quote = false, at = -1; const cuts: number[] = [];
  for (let i = 0; i < line.length; i++) { const c = line[i]; if (c === '"') quote = !quote; else if (!quote && c === ';') cuts.push(i); else if (!quote && c === ':') { at = i; break; } }
  if (at < 1) return null;
  const parts: string[] = []; let from = 0; for (const c of [...cuts, at]) { parts.push(line.slice(from, c)); from = c + 1; }
  const name = parts.shift()!.toUpperCase(); if (!/^[A-Z0-9-]+$/.test(name)) return null;
  const params: Record<string, string> = Object.create(null);
  for (const p of parts) { const i = p.indexOf('='); if (i > 0) params[p.slice(0, i).toUpperCase()] = p.slice(i + 1).replace(/^"|"$/g, ''); }
  return { name, params, value: line.slice(at + 1) };
}
const unescape = (s: string) => s.replace(/\\([nN\\;,])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
/** Uma linha, sem link, e-mail ou telefone: título de reserva costuma trazer os três. */
const clean = (s: string, max: number) => unescape(s.slice(0, 600)).replace(/https?:\S+|\S+@\S+|\+?\d[\d\s().-]{6,}\d/gi, '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/* Tempo -------------------------------------------------------------------------------------------------------------- */
const cache = new Map<string, Intl.DateTimeFormat>();
function clock(tz: string) { let f = cache.get(tz); if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); if (cache.size > 50) cache.clear(); cache.set(tz, f); } return f; }
/** Hora local (como se fosse UTC) no fuso -> instante. Duas passadas acertam a virada do horário de verão. */
export function zonedToUtc(wall: number, tz: string): number {
  const shown = (t: number) => { const p = Object.fromEntries(clock(tz).formatToParts(t).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second); };
  const t = wall - (shown(wall) - wall); return wall - (shown(t) - t);
}
const zone = (id: string): string | null => { const z = WINDOWS[id] || id.replace(/^\/[^/]+\/(Olson_[^/]+\/|\d+\/)?/, ''); try { clock(z); return z; } catch { return null; } };
interface When { wall: number; date: boolean; tz: string | null /** null = UTC */ }
function parseWhen(p: Prop, local: string): When {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(p.value.trim()); if (!m) throw new IcalError('data ou hora fora do padrão');
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0, m[6] || 0].map(Number), wall = Date.UTC(y, mo - 1, d, h, mi, Math.min(s, 59)), back = new Date(wall);
  if (y < 1970 || y > 2100 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) throw new IcalError('data ou hora inexistente');
  if (!m[4]) return { wall, date: true, tz: local };
  if (m[7]) return { wall, date: false, tz: null };
  if (!p.params.TZID) return { wall, date: false, tz: local };        // flutuante: hora do condomínio
  const tz = zone(p.params.TZID); if (!tz) throw new IcalError(`fuso "${p.params.TZID.slice(0, 40)}" não reconhecido`);
  return { wall, date: false, tz };
}
const instant = (wall: number, w: When) => (w.tz ? zonedToUtc(wall, w.tz) : wall);
const show = (wall: number, w: When) => (w.date ? new Date(wall).toISOString().slice(0, 10) : new Date(instant(wall, w)).toISOString());
function duration(v: string): { days: number; ms: number } {
  const m = /^\+?P(?:(\d{1,3})W|(?:(\d{1,3})D)?(?:T(?:(\d{1,4})H)?(?:(\d{1,5})M)?(?:(\d{1,6})S)?)?)$/.exec(v.trim()); if (!m || v.trim().endsWith('P') || v.trim().endsWith('T')) throw new IcalError('duração fora do padrão');
  return { days: Number(m[1] || 0) * 7 + Number(m[2] || 0), ms: (Number(m[3] || 0) * 3600 + Number(m[4] || 0) * 60 + Number(m[5] || 0)) * 1000 };
}

/* Repetição ---------------------------------------------------------------------------------------------------------- */
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** Início de cada ocorrência, em hora local. Só regras simples e dentro do limite; o resto é recusado com motivo. */
function expand(rule: string, start: When, limit: number, now: number, budget: { steps: number }): { walls: number[]; cut: boolean } {
  const r: Record<string, string> = Object.create(null); for (const x of rule.toUpperCase().split(';')) { const [k, v] = x.split('='); if (k && v) r[k] = v; }
  const bad = Object.keys(r).find((k) => !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST', 'BYMONTHDAY', 'BYMONTH'].includes(k)); if (bad) throw new IcalError('repetição não aceita');
  const every = Number(r.INTERVAL ?? 1), count = r.COUNT ? Number(r.COUNT) : Infinity, first = new Date(start.wall), dom = first.getUTCDate(), mon = first.getUTCMonth();
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.FREQ) || !Number.isInteger(every) || every < 1 || every > 366 || (r.COUNT && (!Number.isInteger(count) || count < 1)) || (r.COUNT && r.UNTIL)) throw new IcalError('repetição não aceita');
  if ((r.BYMONTHDAY && (r.BYMONTHDAY !== String(dom) || !['MONTHLY', 'YEARLY'].includes(r.FREQ))) || (r.BYMONTH && (r.FREQ !== 'YEARLY' || r.BYMONTH !== String(mon + 1)))) throw new IcalError('repetição não aceita');
  const days = r.BYDAY ? r.BYDAY.split(',') : null; if (days && (r.FREQ !== 'WEEKLY' || days.some((d) => !WD.includes(d)))) throw new IcalError('repetição não aceita');
  let until = Infinity; if (r.UNTIL) { const u = parseWhen({ name: 'UNTIL', params: {}, value: r.UNTIL }, start.tz || 'UTC'); until = u.date ? u.wall + DAY - 1 : u.tz ? u.wall : start.tz ? u.wall + (start.wall - instant(start.wall, start)) : u.wall; }
  const out: number[] = [], end = now + HORIZON, wk = WD.indexOf(r.WKST || 'MO'), base = start.wall - ((first.getUTCDay() - wk + 7) % 7) * DAY; let n = 0, cut = false;
  const push = (w: number) => { if (w < start.wall) return true; if (w > until || n >= count) return false; n++; if (w > end || out.length >= limit) { cut = true; return false; } if (w >= now - 60 * DAY) out.push(w); return true; };
  for (let i = 0; ; i++) {
    if (++budget.steps > MAX_STEPS) { cut = true; break; }
    if (r.FREQ === 'DAILY') { if (!push(start.wall + i * every * DAY)) break; }
    else if (r.FREQ === 'WEEKLY') { const list = (days || [WD[first.getUTCDay()]]).map((d) => (WD.indexOf(d) - wk + 7) % 7).sort((a, b) => a - b); if (!list.every((o) => push(base + (i * every * 7 + o) * DAY))) break; }
    else { const m = r.FREQ === 'MONTHLY' ? mon + i * every : mon, y = first.getUTCFullYear() + (r.FREQ === 'YEARLY' ? i * every : 0), w = Date.UTC(y, m, dom) + (start.wall % DAY); if (new Date(w).getUTCDate() !== dom) { if (w > end) break; continue; } if (!push(w)) break; }       // dia 31 pula mês curto
  }
  return { walls: out, cut };
}

/* Leitura ------------------------------------------------------------------------------------------------------------- */
export function readIcal(text: string, o: IcalOptions): IcalResult {
  const maxBytes = o.maxBytes ?? 262144, maxEvents = o.maxEvents ?? 200, maxOcc = o.maxOccurrences ?? 60, now = o.now ?? Date.now(), problems: string[] = [], budget = { steps: 0 };
  if (text.length > maxBytes) throw new IcalError(`Arquivo acima de ${Math.round(maxBytes / 1024)} KB.`);
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.trim());
  if (!/^BEGIN:VCALENDAR\s*$/i.test(lines[0] || '')) throw new IcalError('Este arquivo não é um calendário (.ics).');
  if (lines.length > MAX_LINES || lines.some((l) => l.length > MAX_LINE)) throw new IcalError('Calendário grande demais para ler com segurança.');
  const stack: string[] = [], raw: Prop[][] = []; let cur: Prop[] | null = null, method = '', closed = 0;
  for (const l of lines) {
    const p = parseLine(l); if (!p) { if (cur) problems.push('Uma linha ilegível foi ignorada.'); continue; }
    if (p.name === 'BEGIN') { const k = p.value.trim().toUpperCase(); if (stack.length > 4) throw new IcalError('Calendário malformado.'); stack.push(k); if (k === 'VEVENT') { if (stack.length !== 2) throw new IcalError('Calendário malformado.'); cur = []; } continue; }
    if (p.name === 'END') { const k = p.value.trim().toUpperCase(); if (stack.pop() !== k) throw new IcalError('Calendário malformado: um bloco não foi fechado.'); if (k === 'VEVENT') { raw.push(cur!); cur = null; if (raw.length > maxEvents * 5) throw new IcalError(`Calendário com eventos demais. O limite é ${maxEvents}.`); } if (k === 'VCALENDAR') closed++; continue; }
    if (cur && stack.length === 2) cur.push(p); else if (stack.length === 1 && p.name === 'METHOD') method = p.value.trim().toUpperCase();      // alarme e fuso embutido ficam de fora
  }
  if (stack.length || !closed) throw new IcalError('Calendário incompleto: o arquivo termina antes do fim.');

  const all: IcalEvent[] = []; let truncated = false;
  for (const props of raw) {
    const one = (n: string) => props.find((p) => p.name === n), val = (n: string) => one(n)?.value.trim() || '', name = clean(val('SUMMARY'), 60) || 'Evento sem título';
    try {
      const uid = val('UID').replace(/\s+/g, ''); if (!uid) throw new IcalError('sem identificador (UID)'); if (uid.length > 255) throw new IcalError('identificador longo demais');
      const st = one('DTSTART'); if (!st) throw new IcalError('sem início'); const start = parseWhen(st, o.tz), en = one('DTEND'), du = one('DURATION');
      let len: (w: number) => number;
      if (en) { const e = parseWhen(en, o.tz); if (e.date !== start.date) throw new IcalError('início e fim de tipos diferentes'); const same = e.tz === start.tz, gap = same ? e.wall - start.wall : instant(e.wall, e) - instant(start.wall, start); len = (w) => w + gap; if (gap <= 0) throw new IcalError('fim antes do início'); if (gap > 400 * DAY) throw new IcalError('duração longa demais'); }
      else if (du) { const x = duration(du.value); if (start.date && x.ms) throw new IcalError('duração fora do padrão'); if (x.days * DAY + x.ms <= 0) throw new IcalError('duração fora do padrão'); len = (w) => w + x.days * DAY + x.ms; }
      else if (start.date) len = (w) => w + DAY; else throw new IcalError('sem horário de fim');
      const state = val('STATUS').toUpperCase(), rule = val('RRULE'), rec = one('RECURRENCE-ID'), seq = Number(val('SEQUENCE') || 0), stamp = one('DTSTAMP') || one('LAST-MODIFIED');
      if (!Number.isInteger(seq) || seq < 0 || seq > 1e9) throw new IcalError('versão inválida'); if (rec?.params.RANGE) throw new IcalError('mudança em bloco de ocorrências não é aceita'); if (props.some((p) => p.name === 'RDATE')) throw new IcalError('repetição não aceita'); if (props.filter((p) => p.name === 'RRULE').length > 1) throw new IcalError('repetição não aceita');
      const people = props.filter((p) => p.name === 'ATTENDEE' && !/^(ROOM|RESOURCE|GROUP)$/i.test(p.params.CUTYPE || '')).slice(0, 500).map((p) => ({ name: clean(p.params.CN || '', 120), declined: /^DECLINED$/i.test(p.params.PARTSTAT || '') }));
      const base = { uid, seq, stamp: stamp ? show(parseWhen(stamp, 'UTC').wall, { wall: 0, date: false, tz: null }) : null, status: (method === 'CANCEL' || state === 'CANCELLED' ? 'cancelado' : state === 'TENTATIVE' ? 'tentativo' : 'confirmado') as IcalEvent['status'], title: clean(val('SUMMARY'), 80), all_day: start.date, people, host: clean(one('ORGANIZER')?.params.CN || '', 120), repeats: !!rule };
      const add = (w: number, rid: string) => all.push({ ...base, rid, start: show(w, start), end: show(len(w), start) });
      if (rec) add(start.wall, (() => { const x = parseWhen(rec, o.tz); return show(x.wall, x); })());
      else if (rule && base.status !== 'cancelado') {
        const out = new Set(props.filter((p) => p.name === 'EXDATE').flatMap((p) => p.value.split(',').map((v) => { const x = parseWhen({ ...p, value: v }, o.tz); return show(x.wall, x); }))), x = expand(rule, start, maxOcc, now, budget); truncated ||= x.cut;
        for (const w of x.walls) { const rid = show(w, start); if (!out.has(rid)) add(w, rid); if (all.length > maxEvents * 5) throw new IcalError(`passa do limite de ${maxEvents} eventos`); }
      } else add(start.wall, '');
    } catch (e) { if (!(e instanceof IcalError)) throw e; problems.push(`${name}: ${e.message}.`); }
  }
  // Mesma ocorrência duas vezes: vale a exceção (RECURRENCE-ID) ou a versão maior.
  const best = new Map<string, IcalEvent>(); for (const e of all) { const k = `${e.uid}\n${e.rid}`, b = best.get(k); if (!b || (b.repeats && !e.repeats) || (b.repeats === e.repeats && (e.seq > b.seq || (e.seq === b.seq && (e.stamp || '') >= (b.stamp || ''))))) best.set(k, e); }
  let events = [...best.values()].sort((a, b) => a.start.localeCompare(b.start)); if (events.length > maxEvents) { events = events.slice(0, maxEvents); truncated = true; }
  return { events, problems: [...new Set(problems)].slice(0, 30), truncated };
}

/** Um evento avulso, para a recepção de reuniões. Calendário inteiro ou evento que se repete é recusado. */
export function readMeeting(text: string, o: IcalOptions): IcalEvent {
  const r = readIcal(text, { ...o, maxOccurrences: 2 });
  if (!r.events.length) throw new IcalError(r.problems[0] || 'Nenhum evento no arquivo.');
  if (new Set(r.events.map((e) => e.uid)).size > 1 || r.events.length > 1 || r.events[0].repeats || r.problems.length) throw new IcalError(r.problems[0] || 'Exporte só o evento da reunião. O calendário inteiro não é aceito.');
  if (r.events[0].all_day) throw new IcalError('A reunião precisa ter horário de início e fim.');
  return r.events[0];
}
/** "nome;final do documento;empresa" por linha -> participantes. Aceita ; , ou tabulação e pula o cabeçalho. */
export function readPeople(text: string): { name: string; doc4?: string; org?: string }[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/).map((l) => l.trim()).filter(Boolean), sep = [';', '\t', ','].find((s) => lines.some((l) => l.includes(s))) || ';';
  const rows = lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1'))); if (/^(nome|participante|visitante)/i.test(rows[0]?.[0] || '')) rows.shift();
  if (rows.length > 200) throw new IcalError('Limite de 200 participantes por reunião.');
  return rows.map(([name = '', doc, org]) => ({ name, ...(doc ? { doc4: doc } : {}), ...(org ? { org } : {}) }));
}
