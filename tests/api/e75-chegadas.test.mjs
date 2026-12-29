// Entrega 75 · S3 e S5: leitor de iCalendar e fonte autorizada com provedor falso (sem rede).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeIcs, IcalError, readIcal, readMeeting, readPeople, zonedToUtc } from '../../src/lib/ical.ts';
import { allowedUrl, readSource, syncCalendars } from '../../api/_lib/calendar-sync.ts';

const tz = 'America/Sao_Paulo', now = Date.parse('2027-01-10T12:00:00Z');
const cal = (...ev) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...ev.flat(), 'END:VCALENDAR', ''].join('\r\n'), vev = (...l) => ['BEGIN:VEVENT', 'DTSTAMP:20270101T000000Z', ...l, 'END:VEVENT'];
const read = (t, o = {}) => readIcal(t, { tz, now, ...o }), one = (...l) => { const r = read(cal(vev('UID:a', ...l))); assert.deepEqual(r.problems, []); return r.events[0]; }, why = (...l) => { const r = read(cal(vev('UID:a', 'SUMMARY:X', ...l))); assert.equal(r.events.length, 0); return r.problems[0]; };

test('S5 · linha dobrada, escape e texto limpo de link, e-mail e telefone', () => {
  const e = one('SUMMARY:Reserva\\, casa\\; 2 noi', ' tes\\nhttps://site.exemplo/r/segredo a@b.co 11 98888-7777', 'DESCRIPTION:https://site.exemplo/privado', 'DTSTART;VALUE=DATE:20270201', 'DTEND;VALUE=DATE:20270203');
  assert.equal(e.title, 'Reserva, casa; 2 noites'); assert.deepEqual([e.start, e.end, e.all_day], ['2027-02-01', '2027-02-03', true]); assert.doesNotMatch(JSON.stringify(e), /site\.exemplo|98888|@/);
  // Dobra no meio dos dois bytes do "ã".
  const b = Buffer.from(cal(vev('UID:a', 'SUMMARY:Joã|o', 'DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z')).replace('ã|', '\u0001|')), i = b.indexOf(1); const bytes = Buffer.concat([b.subarray(0, i), Buffer.from([0xc3, 13, 10, 32, 0xa3]), b.subarray(i + 2)]);
  assert.equal(read(decodeIcs(new Uint8Array(bytes))).events[0].title, 'João'); assert.throws(() => decodeIcs(new Uint8Array(300000)), /KB/);
});
test('S5 · fuso: TZID, UTC, flutuante, dia inteiro, nome do Windows e horário de verão', () => {
  assert.equal(one('DTSTART;TZID=America/New_York:20270715T100000', 'DTEND;TZID=America/New_York:20270715T110000').start, '2027-07-15T14:00:00.000Z'); assert.equal(one('DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z').start, '2027-02-01T10:00:00.000Z');
  assert.equal(one('DTSTART:20270201T100000', 'DURATION:PT90M').start, '2027-02-01T13:00:00.000Z'); assert.equal(one('DTSTART:20270201T100000', 'DURATION:PT90M').end, '2027-02-01T14:30:00.000Z'); assert.equal(one('DTSTART;TZID="E. South America Standard Time":20270201T100000', 'DTEND;TZID="E. South America Standard Time":20270201T110000').start, '2027-02-01T13:00:00.000Z');
  assert.equal(one('DTSTART;VALUE=DATE:20270201').end, '2027-02-02'); assert.match(why('DTSTART;TZID=Lua/Base:20270201T100000', 'DTEND;TZID=Lua/Base:20270201T110000'), /fuso "Lua\/Base"/); assert.equal(zonedToUtc(Date.UTC(2027, 2, 14, 3, 30), 'America/New_York'), Date.UTC(2027, 2, 14, 7, 30));
  const r = read(cal(vev('UID:v', 'DTSTART;TZID=America/New_York:20270310T090000', 'DTEND;TZID=America/New_York:20270310T100000', 'RRULE:FREQ=WEEKLY;COUNT=2'))).events; assert.deepEqual(r.map((e) => e.start), ['2027-03-10T14:00:00.000Z', '2027-03-17T13:00:00.000Z'], 'mesma hora local depois da virada');
});
test('S5 · arquivo malformado ou grande é recusado inteiro; evento ruim é apontado sem derrubar os outros', () => {
  for (const t of ['', 'nome;doc', '<html></html>', 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nEND:VCALENDAR', 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nDTSTART:20270201T100000Z', cal(['BEGIN:VEVENT', 'BEGIN:VEVENT', 'END:VEVENT', 'END:VEVENT'])]) assert.throws(() => read(t), IcalError);
  assert.throws(() => read(cal(vev('UID:a', 'SUMMARY:' + 'x'.repeat(21000), 'DTSTART:20270201T100000Z'))), /grande demais/); assert.throws(() => read('BEGIN:VCALENDAR\n' + 'X:1\n'.repeat(100000)), /KB/);
  assert.match(why('DTSTART:20270230T100000Z', 'DTEND:20270230T110000Z'), /inexistente/); assert.match(why('DTSTART:20270201T100000Z', 'DTEND:20270201T090000Z'), /fim antes/); assert.match(why('DTSTART:20270201T100000Z'), /sem horário de fim/); assert.match(why('DTEND:20270201T100000Z'), /sem início/); assert.match(why('DTSTART:20270201T100000Z', 'DURATION:P'), /duração/); assert.match(why('SEQUENCE:-1', 'DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z'), /versão/);
  const r = read(cal(vev('SUMMARY:Sem UID', 'DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z'), vev('UID:b', 'DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z'))); assert.equal(r.events.length, 1); assert.match(r.problems[0], /Sem UID: sem identificador/);
  assert.equal(one('DTSTART:20270201T100000Z', 'DTEND:20270201T110000Z', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'SUMMARY:Alarme', 'END:VALARM').title, '', 'alarme não vira título');
});
test('S5 · repetição hostil fica no limite e não trava', () => {
  const t0 = Date.now(), rule = (r, o = {}) => read(cal(vev('UID:r', 'SUMMARY:R', 'DTSTART;VALUE=DATE:20270111', 'DTEND;VALUE=DATE:20270112', 'RRULE:' + r)), o);
  for (const r of ['FREQ=SECONDLY', 'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;INTERVAL=1e9', 'FREQ=DAILY;COUNT=-5', 'FREQ=DAILY;COUNT=5;UNTIL=20270201', 'FREQ=DAILY;BYSETPOS=1', 'FREQ=MONTHLY;BYDAY=2MO', 'FREQ=YEARLY;BYMONTH=7', 'INTERVAL=2']) { const x = rule(r); assert.equal(x.events.length, 0, r); assert.match(x.problems[0], /repetição não aceita/, r); }
  const big = rule('FREQ=DAILY;COUNT=999999999'); assert.equal(big.events.length, 60); assert.equal(big.truncated, true); assert.equal(rule('FREQ=DAILY', { maxOccurrences: 5 }).events.length, 5); assert.equal(rule('FREQ=YEARLY').events.length, 2, 'horizonte de 400 dias');
  const old = read(cal(...Array.from({ length: 30 }, (_, i) => vev('UID:o' + i, 'DTSTART;VALUE=DATE:19700101', 'RRULE:FREQ=DAILY')))); assert.ok(old.events.length <= 200 && old.truncated); assert.throws(() => read(cal(...Array.from({ length: 1001 }, (_, i) => vev('UID:o' + i, 'DTSTART;VALUE=DATE:20270201')))), /demais/); assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
});
test('S5 · série: exceção, data excluída, dia 31, semana e versão maior', () => {
  const r = read(cal(vev('UID:s', 'DTSTART:20270111T130000Z', 'DTEND:20270111T140000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270121T000000Z', 'EXDATE:20270113T130000Z'), vev('UID:s', 'RECURRENCE-ID:20270118T130000Z', 'SEQUENCE:3', 'DTSTART:20270118T150000Z', 'DTEND:20270118T160000Z'), vev('UID:s', 'RECURRENCE-ID:20270120T130000Z', 'STATUS:CANCELLED', 'DTSTART:20270120T130000Z', 'DTEND:20270120T140000Z'))).events;
  assert.deepEqual(r.map((e) => [e.rid.slice(5, 10), e.start.slice(11, 13), e.status, e.seq]), [['01-11', '13', 'confirmado', 0], ['01-18', '15', 'confirmado', 3], ['01-20', '13', 'cancelado', 0]]);
  assert.deepEqual(read(cal(vev('UID:m', 'DTSTART;VALUE=DATE:20270131', 'RRULE:FREQ=MONTHLY;COUNT=3'))).events.map((e) => e.start), ['2027-01-31', '2027-03-31', '2027-05-31']);
  const v = read(cal(vev('UID:d', 'SEQUENCE:1', 'DTSTART;VALUE=DATE:20270201'), vev('UID:d', 'SEQUENCE:2', 'DTSTART;VALUE=DATE:20270205'))).events; assert.deepEqual(v.map((e) => [e.seq, e.start]), [[2, '2027-02-05']]); assert.equal(read(cal(['METHOD:CANCEL'], vev('UID:c', 'DTSTART;VALUE=DATE:20270201'))).events[0].status, 'cancelado');
});
test('S3 · só um evento avulso; participantes sem e-mail, sala ou quem recusou marcado; lista até 200', () => {
  const m = readMeeting(cal(vev('UID:reu', 'SUMMARY:Reunião', 'SEQUENCE:2', 'DTSTART:20270201T130000Z', 'DTEND:20270201T140000Z', 'ORGANIZER;CN=Ana Host:mailto:ana@x.co', 'ATTENDEE;CN="Silva, João";PARTSTAT=ACCEPTED:mailto:joao@x.co', 'ATTENDEE;CN=Bia;PARTSTAT=DECLINED:mailto:bia@x.co', 'ATTENDEE;CUTYPE=ROOM;CN=Sala 1:mailto:sala@x.co', 'ATTENDEE:mailto:semnome@x.co')), { tz, now });
  assert.deepEqual(m.people, [{ name: 'Silva, João', declined: false }, { name: 'Bia', declined: true }, { name: '', declined: false }]); assert.equal(m.host, 'Ana Host'); assert.doesNotMatch(JSON.stringify(m), /@/);
  const e = (u, ...x) => vev('UID:' + u, 'DTSTART:20270201T130000Z', 'DTEND:20270201T140000Z', ...x); assert.throws(() => readMeeting(cal(e('a'), e('b')), { tz, now }), /calendário inteiro/); assert.throws(() => readMeeting(cal(e('a', 'RRULE:FREQ=DAILY;COUNT=1')), { tz, now }), /calendário inteiro/); assert.throws(() => readMeeting(cal(vev('UID:a', 'DTSTART;VALUE=DATE:20270201')), { tz, now }), /horário/); assert.throws(() => readMeeting(cal(), { tz, now }), /Nenhum evento/);
  assert.deepEqual(readPeople('\uFEFFNome;Documento;Empresa\r\nAna Lima;1234;Cliente\r\n"Bia Reis";;\r\n'), [{ name: 'Ana Lima', doc4: '1234', org: 'Cliente' }, { name: 'Bia Reis' }]); assert.deepEqual(readPeople('Rui Convidado\n;1234'), [{ name: 'Rui Convidado' }, { name: '', doc4: '1234' }], 'separador vale mesmo fora da primeira linha'); assert.throws(() => readPeople(Array.from({ length: 201 }, (_, i) => 'P ' + i).join('\n')), /200/);
});

const src = (x = {}) => ({ id: 's1', url: 'https://agenda.exemplo.com/ical/segredo.ics', host: 'agenda.exemplo.com', timezone: tz, timeout_ms: 60, max_bytes: 4000, ...x }), good = cal(vev('UID:a', 'DTSTART;VALUE=DATE:20270201', 'DTEND;VALUE=DATE:20270203'));
test('S5 · fonte autorizada com provedor falso: host, redirecionamento, tempo, tamanho e formato', async () => {
  for (const u of ['http://agenda.exemplo.com/a', 'https://outro.com/a', 'https://a:b@agenda.exemplo.com/a', 'https://agenda.exemplo.com:444/a', 'ftp://agenda.exemplo.com/a', 'lixo']) assert.equal(allowedUrl(u, 'agenda.exemplo.com'), false, u); assert.equal(allowedUrl('https://127.0.0.1/a', '127.0.0.1'), false);
  let calls = 0; const run = (f, x) => readSource(src(x), async (u, i) => { calls++; assert.equal(i.redirect, 'manual'); return f(u, i); }).then((r) => r.result);
  assert.equal(await run(() => new Response(good), { url: 'https://10.0.0.1/a' }), 'bloqueado'); assert.equal(calls, 0, 'endereço fora da lista nem é buscado');
  assert.equal(await run(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })), 'bloqueado'); assert.equal(calls, 1, 'não segue redirecionamento'); assert.equal(await run(() => new Response('x', { status: 500 })), 'falha'); assert.equal(await run(() => { throw new Error('rede'); }), 'falha');
  assert.equal(await run(() => new Promise(() => {})), 'tempo'); assert.equal(await run(() => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); } }))), 'tempo', 'corpo que não termina'); assert.equal(await run(() => new Response('x'.repeat(5000))), 'tamanho'); assert.equal(await run(() => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1000)); } }), {})), 'tamanho', 'corpo sem fim declarado');
  assert.equal(await run(() => new Response('<html>')), 'formato'); assert.equal(await run(() => new Response(cal(vev('UID:a', 'DTSTART;VALUE=DATE:20270201', 'RRULE:FREQ=SECONDLY')))), 'formato', 'leitura parcial não vira cancelamento'); const ok = await readSource(src(), async () => new Response(good)); assert.equal(ok.result, 'ok'); assert.equal(ok.events.length, 1); assert.match(ok.hash, /^[0-9a-f]{64}$/); assert.equal('people' in ok.events[0], false);
});
test('S5 · rotina: relatório só com contagens, sem endereço; sem fonte não busca nada', async () => {
  const sent = [], svc = (list) => ({ rpc: async (fn, a) => (fn === 'calendar_sources_due' ? { data: list } : (sent.push(a), { data: { state: a.p_result === 'ok' ? 'lido' : 'falha', ...(a.p_result === 'ok' ? {} : { error: a.p_result }) } })) });
  const seen = [], log = console.log, err = console.error; console.log = console.error = (...a) => seen.push(a.join(' ')); let out; try { out = await syncCalendars(svc([src(), src({ id: 's2', url: 'https://mal.com/x' })]), async () => new Response(good)); } finally { console.log = log; console.error = err; }
  assert.deepEqual(out, { lido: 1, bloqueado: 1 }); assert.doesNotMatch(JSON.stringify([out, sent, seen]), /segredo|https?:/); assert.deepEqual(await syncCalendars(svc([]), async () => assert.fail('sem fonte não há busca')), {});
});

test('S5 · título enorme no calendário não trava o servidor', async () => {
  const mod = await import('../../src/lib/ical.ts'), read = mod.parseIcal || mod.parseCalendar || mod.readIcal, one = (i) => `BEGIN:VEVENT\r\nUID:g${i}\r\nDTSTART;VALUE=DATE:20270110\r\nDTEND;VALUE=DATE:20270112\r\nSUMMARY:${'a'.repeat(19000)}\r\nEND:VEVENT\r\n`, t = Date.now();
  assert.ok(read, 'leitor exportado'); try { read(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${Array.from({ length: 12 }, (_, i) => one(i)).join('')}END:VCALENDAR\r\n`, 'America/Sao_Paulo'); } catch (e) { assert.match(e.message, /./); } assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
});
