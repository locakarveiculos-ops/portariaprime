// Foto na retirada: desligada por padrão; ativação só pelo síndico do próprio condomínio (senha recente, versão,
// idempotência) publicando termo LGPD versionado + aviso individual por morador ativo; escolha por ato; envio de uso
// único; consulta restrita e auditada; prazo exato; desativação imediata; limpeza; trava de emergência só desliga.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

let db, A, B, admA, admB, portA, portB, unitA1, unitA2, unitB1, loc, m1, m2, m3, gone, both;
const uuid = () => crypto.randomUUID();
const NOW = '2026-12-18T15:00:00Z';
const rejects = (p, re) => assert.rejects(p, (e) => re.test(e.message) || assert.fail(e.message));
const provision = async (u, slug, doc) => (await db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: slug, p_slug: slug,
  p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;

/** Como o PostgREST: claims completos (login recente) além do sub; relógio do teste. */
async function asFresh(uid, fn, args, { loginAt = NOW, now = NOW } = {}) {
  const keys = Object.keys(args);
  await db.raw.exec('begin');
  try {
    await db.raw.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    await db.raw.query(`select set_config('request.jwt.claims', $1, true)`,
      [JSON.stringify({ sub: uid, aal: 'aal1', amr: [{ method: 'password', timestamp: Math.floor(Date.parse(loginAt) / 1000) }] })]);
    await db.raw.query(`select set_config('app.test_now', $1, true)`, [now]);
    await db.raw.exec('set local role authenticated');
    const r = await db.raw.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
    await db.raw.exec('commit');
    return r.rows[0].r;
  } catch (e) { await db.raw.exec('rollback'); throw e; }
}
const svc = async (fn, args) => {
  const keys = Object.keys(args);
  return (await db.service(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k])))[0].r;
};
const FORM = { p_retention: 90, p_legal_basis: 'legitimo_interesse', p_controller_contact: 'sindico@cond-a.invalid',
  p_request_channel: 'portaria@cond-a.invalid ou presencialmente na administração', p_assessment: 'Contestações de retirada frequentes; foto opcional e por prazo curto.' };
const admin = (u, t) => asFresh(u, 'pickup_photo_admin', { p_tenant: t });
const activate = async (u, t, extra = {}) => asFresh(u, 'pickup_photo_activate',
  { p_tenant: t, p_expected_version: (await admin(u, t)).version, ...FORM, p_idem: uuid(), ...extra });

async function resident(email, tenant, units, status = 'active') {
  const id = await db.createUser(email, { name: email.split('@')[0] });
  await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'morador',$3)", [tenant, id, status]);
  for (const u of units) await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [tenant, u, id]);
  return id;
}
async function pickup(names = ['Maria Souza'], who = portA, tenant = A, unit = unitA1) {
  const ids = [];
  for (const name of names) {
    const pkg = await db.rpc(who, 'receive_and_store', { p_tenant: tenant, p_idempotency_key: uuid(), p_unit: unit, p_tracking: null, p_carrier: 'Correios',
      p_recipient: 'Maria Souza', p_notes: null, p_storage_location: tenant === A ? loc : null, p_label_sha256: null, p_courier: 'João - Loggi', p_received_by_name: 'Porteiro' });
    const [{ id: person }] = await db.sql('select id from auth.users where id=$1', [who]);
    const sig = `${tenant}/packages/${pkg.id}/signature-${uuid().replace(/-/g, '').slice(0, 16)}.png`;
    const photo = `${tenant}/packages/${pkg.id}/handover-${uuid().replace(/-/g, '').slice(0, 16)}.jpg`;
    for (const o of [sig, photo]) await db.service("insert into storage.objects(bucket_id,name,owner) values('tenant-private',$1,$2)", [o, person]);
    await db.rpc(who, 'deliver_package', { p_tenant: tenant, p_package: pkg.id, p_request: uuid(), p_qr: null, p_picked_up_by: name,
      p_recipient_kind: 'morador', p_signature_path: sig, p_item_photo_path: photo, p_manual_reason: 'Morador sem celular para mostrar o QR' });
    ids.push(pkg.id);
  }
  return ids;
}

before(async () => {
  db = await createDb();
  db.setNow(NOW);
  await db.sql('update plans set published = true');
  admA = await db.createUser('sindico-a@foto.invalid', { name: 'Síndica A' });
  admB = await db.createUser('sindico-b@foto.invalid', { name: 'Síndico B' });
  portA = await db.createUser('porteiro-a@foto.invalid', { name: 'Porteiro A' });
  portB = await db.createUser('porteiro-b@foto.invalid', { name: 'Porteiro B' });
  A = await provision(admA, 'foto-a', '11444777000161');
  B = await provision(admB, 'foto-b', '11222333000181');
  [{ id: unitA1 }] = await db.as(admA, "insert into units(tenant_id,block,label) values($1,'A','101') returning id", [A]);
  [{ id: unitA2 }] = await db.as(admA, "insert into units(tenant_id,block,label) values($1,'A','102') returning id", [A]);
  [{ id: unitB1 }] = await db.as(admB, "insert into units(tenant_id,block,label) values($1,'A','101') returning id", [B]);   // mesmo número
  for (const [adm, t, email, p] of [[admA, A, 'porteiro-a@foto.invalid', portA], [admB, B, 'porteiro-b@foto.invalid', portB]]) {
    const inv = await db.rpc(adm, 'create_invitation', { p_tenant: t, p_email: email, p_role: 'porteiro', p_unit: null, p_permissions: '{}' });
    await db.rpc(p, 'accept_invitation', { p_token: inv.token });
  }
  const [{ id: conc }] = await db.sql('select id from concierge_locations where tenant_id=$1', [A]);
  [{ id: loc }] = await db.as(admA, "insert into storage_locations(tenant_id,concierge_location_id,code,rack,shelf,capacity) values($1,$2,'A1','Estante A','P1',50) returning id", [A, conc]);
  // A: 3 moradores ativos (dois na mesma unidade; um com duas unidades), um desligado; um deles também mora em B.
  m1 = await resident('m1@foto.invalid', A, [unitA1]);
  m2 = await resident('m2@foto.invalid', A, [unitA1, unitA2]);
  m3 = await resident('m3@foto.invalid', A, [unitA2]);
  gone = await resident('saiu@foto.invalid', A, [unitA1], 'revoked');
  await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'morador','active')", [B, m1]);
  await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [B, unitB1, m1]);
  both = m1;
  await db.sql("insert into push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth) values ($1,$2,'https://fcm.googleapis.com/fcm/send/teste-foto-1','k','a')", [A, m2]);
});
after(async () => { await db?.raw.close(); });

test('padrão: ninguém habilitado; portaria não recebe oferta de foto; nada gravado pela migration', async () => {
  assert.deepEqual(await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A }), { enabled: false });
  const [c] = await db.sql(`select (select count(*)::int from app.pickup_photo_settings where enabled) habilitados,
    (select count(*)::int from public.privacy_notices) avisos, (select count(*)::int from app.pickup_photo_acts) atos`);
  assert.deepEqual(c, { habilitados: 0, avisos: 0, atos: 0 });
  const s = await admin(admA, A);
  assert.equal(s.enabled, false);
  assert.equal(s.retention_days, 90);
  assert.equal(s.active_residents, 3, 'conta só moradores ativos com unidade ativa, sem duplicar');
});

test('só o síndico do próprio condomínio, com senha recente, ativa; porteiro, morador e outro síndico não', async () => {
  await rejects(activate(portA, A), /síndico/);
  await rejects(activate(m1, A), /síndico/);
  await rejects(asFresh(admB, 'pickup_photo_activate', { p_tenant: A, p_expected_version: 0, ...FORM, p_idem: uuid() }), /síndico/);
  await rejects(asFresh(admA, 'pickup_photo_activate', { p_tenant: A, p_expected_version: 0, ...FORM, p_idem: uuid() },
    { loginAt: '2026-12-18T14:00:00Z' }), /Confirme sua senha/);
  await rejects(activate(admA, A, { p_assessment: 'curta' }), /Preencha/);
  // Prévia não grava nada.
  const p = await asFresh(admA, 'pickup_photo_preview', { p_tenant: A, p_retention: 90, p_legal_basis: null, p_controller_contact: '', p_request_channel: FORM.p_request_channel, p_assessment: FORM.p_assessment });
  assert.deepEqual(p.missing, ['legal_basis', 'controller_contact']);
  assert.equal(p.recipients, 3);
  assert.equal((await db.sql('select count(*)::int n from public.privacy_notices'))[0].n, 0);
});

test('ativar: termo novo com UMA seção, termo personalizado e aceites preservados, 3 avisos em A e zero em B', async () => {
  // Termo personalizado já publicado e aceito por um morador.
  const t = await db.rpc(admA, 'privacy_term_save', { p_tenant: A, p_id: null, p_version: '1', p_title: 'Termo do Condomínio A', p_content: 'Texto personalizado do condomínio A sobre dados pessoais. '.repeat(3), p_note: null });
  await asFresh(admA, 'privacy_term_publish', { p_tenant: A, p_id: t.id });
  const [term1] = await db.sql('select content_hash from privacy_terms where id=$1', [t.id]);
  await db.sql("insert into privacy_acknowledgements (tenant_id,user_id,privacy_term_id,term_version,term_hash,action_source,statement) values ($1,$2,$3,'1',$4,'cadastro_portal','ok')",
    [A, m1, t.id, term1.content_hash]);
  const idem = uuid();
  const v0 = (await admin(admA, A)).version;
  const r = await asFresh(admA, 'pickup_photo_activate', { p_tenant: A, p_expected_version: v0, ...FORM, p_idem: idem });
  assert.equal(r.enabled, true);
  assert.equal(r.recipients, 3);
  // Clique duplo / reenvio: mesma operação, nada novo.
  const again = await asFresh(admA, 'pickup_photo_activate', { p_tenant: A, p_expected_version: v0, ...FORM, p_idem: idem });
  assert.equal(again.replayed, true);
  assert.equal(again.notice_id, r.notice_id);
  // Versão desatualizada (outro síndico salvou antes): recusa.
  await rejects(asFresh(admA, 'pickup_photo_activate', { p_tenant: A, p_expected_version: v0, ...FORM, p_retention: 60, p_idem: uuid() }), /alterada por outra pessoa/);
  // Salvar sem mudança: sem nova versão nem aviso.
  assert.equal((await activate(admA, A)).unchanged, true);

  const terms = await db.sql('select status, content from privacy_terms where tenant_id=$1 order by created_at', [A]);
  assert.deepEqual(terms.map((x) => x.status), ['archived', 'published']);
  assert.ok(terms[1].content.startsWith('Texto personalizado do condomínio A'), 'conteúdo personalizado preservado');
  assert.equal(terms[1].content.split('[secao:foto-retirada]').length - 1, 1, 'uma seção só');
  assert.match(terms[1].content, /até 90 dias/);
  assert.equal((await db.sql('select count(*)::int n from privacy_acknowledgements where tenant_id=$1', [A]))[0].n, 1, 'aceite antigo preservado e não migrado');

  const rec = await db.sql('select tenant_id, user_id from privacy_notice_recipients order by user_id');
  assert.deepEqual(new Set(rec.map((x) => x.user_id)), new Set([m1, m2, m3]));
  assert.ok(rec.every((x) => x.tenant_id === A), 'nenhum aviso no condomínio B');
  assert.ok(!rec.some((x) => x.user_id === gone), 'desligado não recebe');
  assert.equal((await db.sql("select count(*)::int n from notifications where kind='privacy_update' and tenant_id=$1", [A]))[0].n, 3);
  assert.equal((await db.sql("select count(*)::int n from notifications where kind='privacy_update' and tenant_id=$1", [B]))[0].n, 0);
  const jobs = await db.sql("select recipient, status from notification_jobs where event='privacy_update'");
  assert.deepEqual(jobs.map((j) => j.recipient), [m2], 'push só para quem tem aparelho inscrito; texto genérico no envio');
  assert.equal((await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A })).enabled, true);
  assert.equal((await db.rpc(portB, 'pickup_photo_policy', { p_tenant: B })).enabled, false, 'B continua desligado');
});

test('morador: aviso na caixa, abrir/adiar/ciência separados; um morador não marca pelo outro', async () => {
  const { notices } = await db.rpc(m1, 'my_privacy_notices', { p_tenant: A });
  assert.equal(notices.length, 1);
  assert.match(notices[0].body, /Você pode retirar normalmente sem foto/);
  assert.equal(notices[0].acknowledged_at, null);
  const d = await db.rpc(m1, 'privacy_notice_mark', { p_tenant: A, p_notice: notices[0].id, p_action: 'deferred' });
  assert.ok(d.opened_at && !d.acknowledged_at, 'adiar não é ciência');
  const k = await db.rpc(m1, 'privacy_notice_mark', { p_tenant: A, p_notice: notices[0].id, p_action: 'acknowledged' });
  assert.ok(k.acknowledged_at);
  await rejects(db.rpc(m3, 'privacy_notice_mark', { p_tenant: B, p_notice: notices[0].id, p_action: 'acknowledged' }), /não encontrado/);
  assert.equal((await db.rpc(m1, 'my_privacy_notices', { p_tenant: B })).notices.length, 0, 'vínculo em B não vê o aviso de A');
  // Ciência não cria autorização nem foto.
  assert.equal((await db.sql('select count(*)::int n from app.pickup_photo_acts'))[0].n, 0);
  // Morador que entra depois recebe o aviso vigente no primeiro acesso.
  const late = await resident('novo@foto.invalid', A, [unitA2]);
  assert.equal((await db.rpc(late, 'my_privacy_notices', { p_tenant: A })).notices.length, 1);
});

test('retirada com foto: um ato, várias encomendas, envio de uso único, nenhum reaproveitamento', async () => {
  const pol = await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A });
  const pkgs = await pickup(['Maria Souza', 'Maria Souza']);
  const act = uuid();
  const r = await db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: act, p_packages: pkgs, p_choice: 'com_foto', p_term: pol.privacy_term_id });
  assert.equal(r.choice, 'com_foto');
  assert.match(r.upload_token, /^[0-9a-f]{64}$/);
  await rejects(db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: pkgs, p_choice: 'com_foto', p_term: pol.privacy_term_id }), /já tem escolha/);
  await rejects(db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: act, p_packages: pkgs, p_choice: 'sem_foto', p_term: null }), /já registrada/);
  const begin = await svc('pickup_photo_upload_begin', { p_token: r.upload_token });
  assert.equal(begin.ok, true);
  assert.match(begin.object_key, new RegExp(`^t/${A}/[0-9a-f]{32}\\.jpg$`), 'chave opaca, sem dado pessoal');
  assert.equal((await svc('pickup_photo_upload_begin', { p_token: r.upload_token })).ok, false, 'replay recusado');
  const sha = 'a'.repeat(64);
  assert.equal((await svc('pickup_photo_upload_finish', { p_id: begin.id, p_ok: true, p_bytes: 120000, p_sha: sha, p_error: null })).ok, true);
  assert.equal((await svc('pickup_photo_upload_finish', { p_id: begin.id, p_ok: true, p_bytes: 1, p_sha: 'b'.repeat(64), p_error: null })).reason, 'late', 'não substitui');
  const [a] = await db.sql('select status, sha256, expires_at, (select count(*)::int from app.pickup_photo_packages where act=x.id) n from app.pickup_photo_acts x where act_id=$1', [act]);
  assert.deepEqual([a.status, a.sha256, a.n], ['disponivel', sha, 2]);
  assert.equal(new Date(a.expires_at).toISOString(), new Date(Date.parse(NOW) + 90 * 864e5).toISOString(), 'retirada + 90 dias');
  // Escolha sem foto, termo divergente vira sem foto, retirada antiga/de outro porteiro não recebe escolha.
  const [p2] = await pickup(['João Lima']);
  assert.equal((await db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: [p2], p_choice: 'com_foto', p_term: uuid() })).choice, 'sem_foto');
  const [p3] = await pickup(['Ana Paula']);
  await rejects(db.rpc(portB, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: [p3], p_choice: 'com_foto', p_term: pol.privacy_term_id }), /Sem permissão/);
  db.setNow('2026-12-18T15:20:00Z');
  await rejects(db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: [p3], p_choice: 'sem_foto', p_term: null }), /fora do prazo/);
  db.setNow(NOW);
  // Duas pessoas no mesmo ato: recusado (foto de uma não vale para a outra).
  const mix = [...await pickup(['Pessoa Um']), ...await pickup(['Pessoa Dois'])];
  await rejects(db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: mix, p_choice: 'com_foto', p_term: pol.privacy_term_id }), /não encontrada/);
  globalThis.__pkg = pkgs[0];
});

test('consulta: só síndico de A com motivo e senha recente; prazo exato nos dias 89, 90 e 91; tudo registrado', async () => {
  const pkg = globalThis.__pkg;
  const args = { p_tenant: A, p_package: pkg, p_category: 'contestacao_retirada', p_reason: 'Morador diz que não retirou a encomenda', p_case: 'OC-12' };
  await rejects(asFresh(portA, 'pickup_photo_reveal', args), /síndico/);
  await rejects(asFresh(m1, 'pickup_photo_reveal', args), /síndico/);
  await rejects(asFresh(admB, 'pickup_photo_reveal', args), /síndico/);
  await rejects(asFresh(admA, 'pickup_photo_reveal', { ...args, p_category: 'curiosidade' }), /motivo/);
  await rejects(asFresh(admA, 'pickup_photo_reveal', args, { loginAt: '2026-12-18T13:00:00Z' }), /Confirme sua senha/);
  const ok = await asFresh(admA, 'pickup_photo_reveal', args);
  assert.match(ok.object_key, /^t\//);
  const day = (d) => new Date(Date.parse(NOW) + d * 864e5).toISOString();
  assert.ok(await asFresh(admA, 'pickup_photo_reveal', args, { now: day(89), loginAt: day(89) }));
  await rejects(asFresh(admA, 'pickup_photo_reveal', args, { now: day(90), loginAt: day(90) }), /indisponível/, 'bloqueia no instante do vencimento');
  await rejects(asFresh(admA, 'pickup_photo_reveal', args, { now: day(91), loginAt: day(91) }), /indisponível/);
  const log = await asFresh(admA, 'pickup_photo_access_list', { p_tenant: A });
  assert.equal(log.filter((l) => l.result === 'allowed').length, 2);
  assert.ok(log.every((l) => !JSON.stringify(l).includes('t/')), 'registro sem chave/URL');
  await rejects(db.sql('update app.pickup_photo_access_log set detail = $1', ['x']), /append-only/);
  await rejects(db.service('select count(*) from app.pickup_photo_access_log'), /permission denied/);
  // Porteiro só vê o estado (sem botão de consulta).
  const st = await db.rpc(portA, 'pickup_photo_lookup', { p_tenant: A, p_package: pkg });
  assert.deepEqual([st.status, st.can_view], ['disponivel', false]);
});

test('limpeza: vence, remove do R2 (reexecução idempotente, erro temporário com nova tentativa), recolhe envio abandonado', async () => {
  const later = new Date(Date.parse(NOW) + 91 * 864e5).toISOString();
  db.setNow(later);
  const c = await svc('pickup_photo_cleanup_claim', { p_limit: 50 });
  assert.ok(c.expired >= 1);
  const item = c.items.find(Boolean);
  await svc('pickup_photo_cleanup_done', { p_id: item.id, p_ok: false, p_error: 'R2 indisponível' });
  const [{ next }] = await db.sql('select next_delete_at > $2::timestamptz next from app.pickup_photo_acts where id=$1', [item.id, later]);
  assert.equal(next, true, 'erro temporário agenda nova tentativa');
  db.setNow(new Date(Date.parse(later) + 3600e3).toISOString());
  const c2 = await svc('pickup_photo_cleanup_claim', { p_limit: 50 });
  for (const i of c2.items) await svc('pickup_photo_cleanup_done', { p_id: i.id, p_ok: true, p_error: null });
  const c3 = await svc('pickup_photo_cleanup_claim', { p_limit: 50 });
  assert.equal(c3.items.length, 0, 'reexecução não repete');
  const [{ s }] = await db.sql('select status s from app.pickup_photo_acts where id=$1', [item.id]);
  assert.equal(s, 'excluida');
  // A encomenda e o comprovante continuam.
  assert.equal((await db.sql('select count(*)::int n from receipts where package_id=$1', [globalThis.__pkg]))[0].n, 1);
  db.setNow(NOW);
});

test('desativar: para na hora (autorizações pendentes invalidadas), publica aviso; emergência só desliga', async () => {
  const pol = await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A });
  const pkgs = await pickup(['Carla Dias']);
  const r = await db.rpc(portA, 'pickup_photo_record', { p_tenant: A, p_act: uuid(), p_packages: pkgs, p_choice: 'com_foto', p_term: pol.privacy_term_id });
  const v = (await admin(admA, A)).version;
  await rejects(asFresh(portA, 'pickup_photo_deactivate', { p_tenant: A, p_expected_version: v, p_idem: uuid() }), /síndico/);
  const d = await asFresh(admA, 'pickup_photo_deactivate', { p_tenant: A, p_expected_version: v, p_idem: uuid() });
  assert.deepEqual([d.enabled, d.notice_published], [false, true]);
  assert.equal((await svc('pickup_photo_upload_begin', { p_token: r.upload_token })).ok, false, 'envio pendente invalidado');
  assert.equal((await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A })).enabled, false);
  const [t] = await db.sql("select content from privacy_terms where tenant_id=$1 and status='published'", [A]);
  assert.match(t.content, /coleta desativada/);
  assert.equal(t.content.split('[secao:foto-retirada]').length - 1, 1);
  assert.equal((await db.rpc(m3, 'my_privacy_notices', { p_tenant: A })).notices.filter((n) => n.current).length, 1, 'só o aviso vigente fica como atual');
  // Reativação gera novo evento e não copia ciência antiga.
  const re = await activate(admA, A);
  assert.equal(re.enabled, true);
  const cur = (await db.rpc(m1, 'my_privacy_notices', { p_tenant: A })).notices.find((n) => n.current);
  assert.equal(cur.acknowledged_at, null, 'ciência anterior não migra');
  // Emergência: desliga a oferta e recusa ativação; nunca liga ninguém.
  await db.sql("insert into app.config values ('pickup_photo_emergency_stop','on')");
  assert.equal((await db.rpc(portA, 'pickup_photo_policy', { p_tenant: A })).enabled, false);
  await rejects(activate(admB, B), /suspensa/);
  assert.equal((await db.sql('select count(*)::int n from app.pickup_photo_settings where tenant_id=$1 and enabled', [B]))[0].n, 0);
  await db.sql("delete from app.config where key='pickup_photo_emergency_stop'");
});

test('outbox: aviso de privacidade só sai para destinatário vigente e ativo', async () => {
  const [{ id }] = await db.sql("select id from privacy_notices where tenant_id=$1 and status='published'", [A]);
  await db.sql("insert into notification_jobs (tenant_id, event, channel, recipient, ref_id, payload) values ($1,'privacy_update','push',$2,$3,'{}') on conflict do nothing", [A, gone, id]);
  await db.sql("insert into notification_jobs (tenant_id, event, channel, recipient, ref_id, payload) values ($1,'privacy_update','email',$2,$3,'{}') on conflict do nothing", [A, m1, id]);
  const rows = await db.sql("select recipient, channel from notification_jobs where event='privacy_update' and ref_id=$1", [id]);
  assert.ok(!rows.some((r) => r.recipient === gone), 'desligado barrado');
  assert.ok(!rows.some((r) => r.channel === 'email'), 'só push');
  assert.ok(both);
});

test('condomínio sem termo próprio: publica versão própria com a seção, avisa só os moradores dele', async () => {
  assert.equal((await db.sql('select count(*)::int n from privacy_terms where tenant_id=$1', [B]))[0].n, 0);
  const r = await activate(admB, B, { p_controller_contact: 'sindico@cond-b.invalid' });
  assert.equal(r.recipients, 1, 'só o morador ativo de B (o mesmo usuário também mora em A)');
  const [t] = await db.sql("select content from privacy_terms where tenant_id=$1 and status='published'", [B]);
  assert.equal(t.content.split('[secao:foto-retirada]').length - 1, 1);
  assert.match(t.content, /sindico@cond-b\.invalid/);
  const mine = (await db.rpc(m1, 'my_privacy_notices', { p_tenant: B })).notices;
  assert.equal(mine.length, 1);
  assert.match(mine[0].body, /^foto-b /, 'texto com o nome do condomínio B');
  // Desliga ao final: estado esperado em produção é tudo desligado.
  await asFresh(admB, 'pickup_photo_deactivate', { p_tenant: B, p_expected_version: (await admin(admB, B)).version, p_idem: uuid() });
});
