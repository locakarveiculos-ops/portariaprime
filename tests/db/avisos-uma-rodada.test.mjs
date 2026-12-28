// Lembrete de encomenda: uma rodada por decisão entre agendador, painel do síndico e assistente (individual e em lote).
// Conta o que está na fila e autorizado (WhatsApp, e-mail, push) e o que aparece no aplicativo. Nada é enviado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID(), H = 3600, D = 86400;
async function setup(opts) {
  const db = await createDb(opts); await db.sql('update plans set published=true');
  const [sind, sind2, por, ana, sindB] = await Promise.all(['s', 's2', 'p', 'ana', 'b'].map((k) => db.createUser(`${k}@av.invalid`)));
  const prov = async (u, slug, doc) => (await db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: slug, p_slug: slug, p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  const A = await prov(sind, 'av-a', '11444777000161'), B = await prov(sindB, 'av-b', '11222333000181');
  await db.sql(`update subscriptions set trial_ends_at = now() + interval '5 years', current_period_end = now() + interval '5 years'`); // o relógio dos cenários anda meses
  const unit = async (u, t, label) => (await db.as(u, 'insert into units(tenant_id,label) values($1,$2) returning id', [t, label]))[0].id;
  const u1 = await unit(sind, A, '101'), u2 = await unit(sind, A, '102'), uB = await unit(sindB, B, '101');
  for (const [u, email, role, un] of [[sind2, 's2@av.invalid', 'admin', null], [por, 'p@av.invalid', 'porteiro', null], [ana, 'ana@av.invalid', 'morador', u1]]) {
    const inv = await db.rpc(sind, 'create_invitation', { p_tenant: A, p_email: email, p_role: role, p_unit: un, p_permissions: '{}' }); await db.rpc(u, 'accept_invitation', { p_token: inv.token });
  }
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email,phone,notify_whatsapp) values($1,$2,$3,'Fictícia','ana@av.invalid',true,'+5511988887777',true)`, [A, u1, ana]);
  await db.raw.exec('begin'); await db.raw.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)", [sind, JSON.stringify({ sub: sind, amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] })]); await db.raw.exec('set local role authenticated');
  const link = (await db.raw.query('select public.assistant_link_save($1,null,$2,$3,$4,null,true) r', [A, sind, '11999990001', 'advanced'])).rows[0].r.id; await db.raw.exec('commit');
  const cfg = (o = {}) => db.sql('update tenant_settings set resident_release_minutes=0, reminder_enabled=$2, reminder_start_hour=0, reminder_end_hour=24, reminder_after_hours=$3, reminder_interval_hours=$4, reminder_max=$5 where tenant_id=$1', [o.t || A, o.on ?? true, o.after ?? 72, o.iv ?? 24, o.max ?? 2]);
  // Cada cenário tem o próprio relógio, dez dias à frente do anterior, e uma encomenda há 73 horas.
  let base = Date.now() + 1000, now = base; const at = (s) => { now = base + s * 1000; db.setNow(new Date(now).toISOString()); }, next = () => { base += 10 * D * 1000; at(0); };
  at(0); let seq = 0;
  const pkg = async ({ hours = 73, un = u1, t = A, u = por } = {}) => { const id = (await db.rpc(u, 'receive_package', { p_tenant: t, p_idempotency_key: uuid(), p_unit: un, p_tracking: `BR-AV-${++seq}`, p_carrier: 'Correios', p_courier: 'Teste' })).id;
    await db.sql('update packages set received_at=$2::timestamptz - make_interval(hours => $3), resident_release_at=null where id=$1', [id, new Date(now).toISOString(), hours]); return id; };
  const confirm = async (action, params) => { const p = (await db.service('select public.assistant_propose($1,$2,$3::jsonb,$4) r', [link, action, JSON.stringify(params), 'Teste']))[0].r; return (await db.service('select public.assistant_confirm($1,$2) r', [link, p.id]))[0].r; };
  const act = { auto: async () => (await db.service('select public.enqueue_package_reminders(200) r'))[0].r, painel: (id, u = sind, t = A) => db.rpc(u, 'package_notice_send', { p_tenant: t, p_package: id }),
    assistente: async (id) => { const r = await confirm('resend_notice', { package_id: id }); if (r.status !== 'done') throw new Error(r.error); return r.result; },
    lote: async (id) => { const r = await confirm('bulk_resend', { package_ids: [id].flat() }); if (r.result.failed.length && ![].concat(id).slice(1).length) throw new Error(r.result.failed[0].error); return r.result; } };
  const count = async (id) => { const j = await db.sql(`select id, channel, split_part(ref_id,':',2)::int n from notification_jobs where event='package_reminder' and payload->>'package_id'=$1 and status='queued'`, [id]); let ok = 0; const by = {};
    for (const x of j) if ((await db.service('select public.notification_is_authorized($1) ok', [x.id]))[0].ok) { ok++; by[`${x.n}/${x.channel}`] = (by[`${x.n}/${x.channel}`] || 0) + 1; }
    assert.ok(Object.values(by).every((n) => n === 1), 'um registro por canal e rodada'); return [ok, (await db.sql(`select count(*)::int n from notifications where package_id=$1 and kind='package_reminder'`, [id]))[0].n]; };
  const close = (id) => db.sql(`update packages set status='DEVOLVIDA', resolution_reason='Fim do cenário', resolved_at=now() where id=$1`, [id]);
  const row = async (id) => (await db.sql('select sent, last_at, last_auto_at from package_reminders where package_id=$1', [id]))[0], state = async (id, u = sind) => (await db.rpc(u, 'package_notice_state', { p_tenant: A })).find((x) => x.id === id);
  return { db, A, B, sind, sind2, por, ana, sindB, u1, u2, uB, cfg, at, next, pkg, act, count, close, row, state, confirm };
}

// [primeiro, segundo, segundos, sai nova rodada?, intervalo automático, automático há 25 h]
const PAIRS = [['painel', 'auto', 1, false], ['auto', 'painel', 1, false], ['assistente', 'auto', 1, false], ['auto', 'assistente', 1, false], ['lote', 'auto', 1, false], ['auto', 'lote', 1, false], ['painel', 'assistente', 1, false], ['assistente', 'painel', 1, false], ['lote', 'painel', 1, false],
  ['painel', 'painel', D - 1, false], ['painel', 'painel', D, true], ['auto', 'painel', D - 1, false], ['auto', 'painel', D, true], ['assistente', 'painel', D - 1, false], ['painel', 'auto', 12 * H - 1, false, 12], ['painel', 'auto', 12 * H, true, 12], ['assistente', 'auto', 12 * H - 1, false, 12], ['assistente', 'auto', 12 * H, true, 12],
  ['assistente', 'assistente', 1799, false], ['assistente', 'assistente', 1800, true], ['painel', 'assistente', 1799, false], ['painel', 'assistente', 1800, true], ['assistente', 'assistente', 1799, false, 24, true], ['assistente', 'assistente', 1800, true, 24, true], ['auto', 'assistente', 1800, false], ['auto', 'assistente', D - 1, false], ['auto', 'assistente', D, true]];
test('uma rodada por decisão: 27 passagens entre agendador, painel, assistente e lote, nos limites de 30 min, 12 h e 24 h', async () => {
  const s = await setup();
  try {
    for (const [a, b, sec, allow, iv = 24, old = false] of PAIRS) {
      const name = `${a} → ${b} após ${sec} s, automático ${iv} h${old ? ', automático há 25 h' : ''}`; s.next(); await s.cfg({ iv }); const id = await s.pkg(); let base = [0, 0];
      if (old) { s.at(-25 * H); await s.db.sql('update packages set received_at = received_at - interval \'25 hours\' where id=$1', [id]); await s.act.auto(); base = [3, 1]; s.at(0); }
      await s.act[a](id); const one = [base[0] + 3, base[1] + 1]; assert.deepEqual(await s.count(id), one, `${name}: primeira`); const before = await s.row(id);
      s.at(sec); let refused = ''; try { await s.act[b](id); } catch (e) { refused = e.message; }
      assert.deepEqual(await s.count(id), allow ? [one[0] + 3, one[1] + 1] : one, name); if (!allow) { if (b !== 'auto') assert.match(refused, /já foi avisada em \d\d\/\d\d às|menos de 30 minutos/, name); assert.deepEqual(await s.row(id), before, `${name}: recusa não mexe na espera`); }
      await s.close(id);
    }
  } finally { await s.db.raw.close(); }
});

test('contador: aviso humano não gasta rodada automática; cota esgotada não libera repetição; teto de 50 manuais', async () => {
  const s = await setup();
  try {
    await s.cfg({ iv: 12 }); const id = await s.pkg(); await s.act.painel(id); assert.equal((await s.row(id)).sent, 0); assert.equal((await s.row(id)).last_auto_at, null);
    s.at(12 * H); await s.act.auto(); s.at(24 * H); await s.act.auto(); assert.equal((await s.row(id)).sent, 2); assert.deepEqual(await s.count(id), [9, 3]); s.at(24 * H + 1); await assert.rejects(s.act.painel(id), /já foi avisada/); s.at(36 * H); await s.act.auto(); assert.deepEqual(await s.count(id), [9, 3], 'limite do condomínio');
    const st = await s.state(id); assert.equal(st.can_send, false); assert.equal(st.origin, 'automatico'); assert.equal(+new Date(st.next_at) - +new Date(st.last_at), D * 1000); s.at(48 * H); assert.equal((await s.state(id)).can_send, true); await s.act.painel(id); assert.deepEqual(await s.count(id), [12, 4]); assert.equal((await s.row(id)).sent, 2);
    s.at(60 * H); await s.act.auto(); assert.deepEqual(await s.count(id), [12, 4], 'aviso manual não devolve rodada automática');
    await s.db.sql('update assistant_resends set n=50 where package_id=$1', [id]); s.at(100 * H); await assert.rejects(s.act.painel(id), /Limite de avisos/); await assert.rejects(s.act.assistente(id), /Limite de avisos/); assert.deepEqual(await s.count(id), [12, 4]);
  } finally { await s.db.raw.close(); }
});

test('sem destinatário não há rodada; só aplicativo conta uma; quem chega depois recebe; 72 h, recusa, retirada, unidade trocada e outro condomínio', async () => {
  const s = await setup();
  try {
    await s.cfg({ max: 3 }); const vazia = await s.pkg({ un: s.u2 }); for (const a of ['painel', 'assistente', 'lote']) await assert.rejects(s.act[a](vazia), /Nenhum morador/); assert.deepEqual(await s.act.auto(), { packages: 0, jobs: 0 }); assert.equal(await s.row(vazia), undefined, 'nada contado');
    assert.equal((await s.db.sql('select count(*)::int n from assistant_resends where package_id=$1', [vazia]))[0].n, 0);
    await s.db.sql(`insert into resident_contacts(tenant_id,unit_id,name,email,notify_email) values($1,$2,'Chegou depois','nova@av.invalid',true)`, [s.A, s.u2]); s.at(1); await s.act.auto(); assert.deepEqual(await s.count(vazia), [1, 0], 'recebe na primeira passada'); await s.close(vazia);
    // Só o aplicativo: contato e push desligados.
    s.next(); await s.db.sql('update tenant_settings set notify_email=false, notify_whatsapp=false, notify_push=false where tenant_id=$1', [s.A]); const app = await s.pkg(); await s.act.painel(app); assert.deepEqual(await s.count(app), [0, 1]); s.at(1); await assert.rejects(s.act.painel(app), /já foi avisada/); await s.act.auto(); assert.deepEqual(await s.count(app), [0, 1]); await s.close(app); await s.db.sql('update tenant_settings set notify_email=true, notify_whatsapp=true, notify_push=true where tenant_id=$1', [s.A]);
    // 72 horas, recusa, retirada.
    s.next(); await s.cfg({ on: false }); const nova = await s.pkg({ hours: 71 }); await assert.rejects(s.act.painel(nova), /72 horas/); assert.equal(await s.state(nova), undefined); s.at(H); await s.act.painel(nova); await s.close(nova);
    s.next(); const rec = await s.pkg(); await s.db.rpc(s.ana, 'resident_reject_package', { p_tenant: s.A, p_package: rec, p_reason: 'cancelled', p_note: null }); for (const a of ['painel', 'assistente']) await assert.rejects(s.act[a](rec), /recusou/); assert.equal(await s.state(rec), undefined); await s.close(rec);
    s.next(); const ret = await s.pkg(); await s.act.painel(ret); await s.db.sql(`update packages set status='RETIRADA', picked_up_at=$2, picked_up_by_name='Ana', pickup_method='qr' where id=$1`, [ret, new Date(Date.now() + 40 * D * 1000).toISOString()]); assert.deepEqual((await s.count(ret))[0], 0, 'pendentes param'); s.at(2 * D); await assert.rejects(s.act.painel(ret), /não aguarda/);
    // Unidade trocada: a espera de liberação vale antes do aviso.
    s.next(); const mov = await s.pkg(); await s.db.sql('update packages set unit_id=$2 where id=$1', [mov, s.u2]); await s.db.sql(`update packages set resident_release_at=received_at + interval '74 hours' where id=$1`, [mov]); await assert.rejects(s.act.painel(mov), /mudou de unidade/); s.at(H); assert.equal((await s.act.painel(mov)).email, 1);
    // Outro condomínio.
    s.next(); const alheia = await s.pkg({ un: s.uB, t: s.B, u: s.sindB }); await assert.rejects(s.act.painel(alheia, s.sind, s.A), /não encontrada/); await assert.rejects(s.act.painel(alheia, s.sind, s.B), /administração/); await assert.rejects(s.act.assistente(alheia), /não encontrada/); await assert.rejects(s.act.painel(alheia, s.ana, s.A), /administração/); await assert.rejects(s.db.rpc(s.por, 'package_notice_state', { p_tenant: s.A }), /permiss/i);
    for (const f of ['app.package_human_reminder(uuid,uuid,text)', 'app.package_reminder_next(public.packages,text)', 'app.assistant_resend(uuid,uuid)', 'public.enqueue_package_reminders(int)']) assert.equal((await s.db.sql(`select has_function_privilege('authenticated',$1,'execute') a`, [f]))[0].a, false, f);
  } finally { await s.db.raw.close(); }
});

test('lote: resultado por item em ordem estável; dois administradores: um aviso', async () => {
  const s = await setup();
  try {
    await s.cfg({ on: false }); const ids = [await s.pkg(), await s.pkg(), await s.pkg()]; await s.act.painel(ids[1]); s.at(1); const r = await s.act.lote([ids[2], ids[1], ids[0], uuid()]); assert.equal(r.ok, 2); assert.equal(r.failed.length, 2); for (const id of ids) assert.deepEqual(await s.count(id), [3, 1]);
    const twice = await s.pkg(); const both = await Promise.allSettled([s.act.painel(twice, s.sind)]); s.at(2); await assert.rejects(s.act.painel(twice, s.sind2), /já foi avisada/); assert.equal(both[0].status, 'fulfilled'); assert.deepEqual(await s.count(twice), [3, 1]); assert.equal((await s.db.sql(`select count(*)::int n from audit_logs where action='package.notice_sent' and target_id=$1`, [twice]))[0].n, 1);
  } finally { await s.db.raw.close(); }
});

test('histórico anterior: automático comprovado pela fila ganha origem; sem prova fica desconhecido e só espera o comum; reaplicar não muda', async () => {
  const s = await setup({ before: '20261229000200' });
  try {
    await s.cfg({ on: false }); const [prova, semProva, bot] = [await s.pkg(), await s.pkg(), await s.pkg()], t = new Date(Date.now() - 2 * H * 1000).toISOString(), ref = (id, n) => s.db.sql(`insert into notification_jobs(tenant_id,event,channel,recipient,ref_id,payload,created_at) values($1,'package_reminder','email','ana@av.invalid',$2,jsonb_build_object('package_id',$3::text),$4)`, [s.A, `${id}:${n}`, id, t]);
    await s.db.sql('insert into package_reminders(tenant_id,package_id,sent,last_at) values($1,$2,1,$4),($1,$3,1,$4)', [s.A, prova, semProva, t]); await ref(prova, 1); await s.db.sql('insert into assistant_resends(tenant_id,package_id,n,last_at) values($1,$2,1,$3)', [s.A, bot, t]); await ref(bot, 50);
    const M = '20261229000200_avisos_uma_rodada.sql'; await s.db.applyMigration(M); const snap = async () => JSON.stringify(await s.db.sql('select package_id, sent, last_at, last_auto_at from package_reminders order by 1')); const one = await snap(); await s.db.applyMigration(M); assert.equal(await snap(), one, 'idempotente');
    assert.equal(+(await s.row(prova)).last_auto_at, +new Date(t)); assert.equal((await s.row(semProva)).last_auto_at, null, 'origem não é deduzida'); assert.deepEqual([(await s.row(bot)).sent, (await s.row(bot)).last_auto_at, +(await s.row(bot)).last_at], [0, null, +new Date(t)], 'reenvio antigo passa a contar na espera');
    assert.equal((await s.state(semProva)).origin, 'desconhecida'); for (const id of [prova, semProva, bot]) await assert.rejects(s.act.painel(id), /já foi avisada/); await assert.rejects(s.act.assistente(prova), /já foi avisada/); assert.ok((await s.act.assistente(semProva)).jobs > 0); assert.ok((await s.act.assistente(bot)).jobs > 0);
  } finally { await s.db.raw.close(); }
});
