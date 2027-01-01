import { world, item, denied, assert, uuid, NEW } from './ops-fixture.mjs';

item('PP-01', 'quatro camadas: contrato, pausa do síndico, restrição pessoal e aptidão; nada liga sozinho', async () => {
  const w = await world({ modules: [] }); const { db, A, sindA, porA, porA2, owner, setModule } = w;
  const cat = await db.sql('select key from module_catalog where default_on and key <> $1', ['parcels']);
  assert.deepEqual(cat, [], 'nenhum módulo novo ligado por padrão');
  for (const m of NEW) assert.equal((await db.rpc(sindA, 'tenant_modules', { p_tenant: A })).find((x) => x.key === m).enabled, false, m);
  await denied(w.view(porA, 'sites'));
  await denied(db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'sites', p_paused: false }), /não contratado/);
  await setModule(A, 'cctv', true); await w.oldOff(A, 'concierge');
  let d = await db.rpc(sindA, 'module_diagnostics', { p_tenant: A });
  const cctv = d.modules.find((m) => m.key === 'cctv');
  assert.equal(cctv.contract, 'contratado'); assert.deepEqual(cctv.missing.map((x) => x.key), ['concierge']); assert.deepEqual(cctv.technical, { devices: 0, ready: 0 });
  assert.equal(d.modules.find((m) => m.key === 'concierge').enabled, false, 'dependência indicada, não ativada');
  await denied(db.rpc(porA, 'module_diagnostics', { p_tenant: A }));

  await setModule(A, 'sites', true); await w.act(sindA, 'sites', 'post_save', { name: 'Guarita 1' });
  assert.equal((await w.view(porA, 'sites')).posts.length, 1);
  const memb = d.team.find((x) => x.role === 'porteiro');
  await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'sites', p_paused: false, p_member: memb.id, p_deny: true });
  const blocked = (await w.one('select user_id from tenant_memberships where id=$1', [memb.id])).user_id;
  await denied(w.view(blocked, 'sites')); await w.view(blocked === porA ? porA2 : porA, 'sites');
  await denied(db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'sites', p_paused: true, p_reason: 'x' }), /motivo/);
  await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'sites', p_paused: true, p_reason: 'Obra no portão' });
  await denied(w.view(sindA, 'sites')); await denied(w.act(sindA, 'sites', 'post_save', { name: 'Outra' }));
  assert.equal((await w.one('select count(*)::int n from guard_posts where tenant_id=$1', [A])).n, 1, 'histórico preservado');
  await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'sites', p_paused: false }); assert.equal((await w.view(sindA, 'sites')).posts.length, 1);
  // Validade contratual vencida bloqueia sem apagar.
  await db.rpc(owner, 'platform_module_set', { p_tenant: A, p_module: 'sites', p_enabled: true, p_reason: 'Prazo de teste', p_valid_until: new Date(Date.now() + 86400000).toISOString() });
  db.setNow(new Date(Date.now() + 2 * 86400000).toISOString()); await denied(w.view(sindA, 'sites')); db.setNow(null);
  // Religar câmera não homologa equipamento.
  const g = await w.one("insert into gateways (tenant_id,name,kind,status) values ($1,'GW','linux','online') returning id", [A]);
  await db.sql("insert into gateway_devices (tenant_id,gateway_id,name,device_type,driver,homologation_status,state) values ($1,$2,'Cam','camera','rtsp','candidate','online')", [A, g.id]);
  await setModule(A, 'cctv', false); await setModule(A, 'cctv', true);
  assert.equal((await w.one('select homologation_status h from gateway_devices where tenant_id=$1', [A])).h, 'candidate');
});

item('PP-02', 'prévia sem escrita, mesmo arquivo duas vezes não duplica, 101 de blocos distintos, fórmula neutralizada, reversão preserva edição posterior', async () => {
  const w = await world(); const { sindA, porA, A, uA, uA2 } = w;
  await w.unit(A, 'A', '001');
  const rows = [
    { line: 2, full_name: 'Ana Souza', block: 'A', unit: '101', phone: '11988880001', email: 'ana@x.invalid' },
    { line: 3, full_name: 'Ana Souza', block: 'B', unit: '101', phone: '11988880002' },
    { line: 4, full_name: 'ANA  SOUZA', block: 'A', unit: '101' },
    { line: 5, full_name: '=HYPERLINK("http://x")Bia', block: 'A', unit: '102' },
    { line: 6, full_name: 'Caio', block: 'A', unit: '1' }, { line: 7, full_name: 'Duda', block: 'A', unit: '001' }];
  const count = () => w.one('select count(*)::int n from resident_import_entries where tenant_id=$1', [A]).then((r) => r.n);
  const p = await w.act(sindA, 'import', 'preview', { rows });
  assert.equal(await count(), 0, 'prévia não grava');
  const by = Object.fromEntries(p.lines.map((l) => [l.line, l.result]));
  assert.deepEqual(by, { 2: 'nova', 3: 'nova', 4: 'duplicada_no_arquivo', 5: 'nova', 6: 'unidade_nao_encontrada', 7: 'nova' });
  const hash = 'a'.repeat(64);
  const c = await w.act(sindA, 'import', 'commit', { rows, hash, source: 'moradores.csv' }); assert.equal(c.changed, 4);
  const e = await w.db.sql('select unit_id, full_name from resident_import_entries where tenant_id=$1', [A]);
  assert.deepEqual(new Set(e.filter((x) => x.full_name === 'Ana Souza').map((x) => x.unit_id)), new Set([uA, uA2]));
  assert(!e.some((x) => /^[=+@-]/.test(x.full_name)), 'sem fórmula');
  const again = await w.act(sindA, 'import', 'commit', { rows, hash }); assert.equal(again.changed, 0); assert.equal(await count(), 4);
  assert((await w.act(sindA, 'import', 'preview', { rows, hash })).same_file, 'avisa arquivo repetido');
  const up = await w.act(sindA, 'import', 'commit', { rows: [{ full_name: 'Ana Souza', unit_id: uA, phone: '11977770001' }, { full_name: 'Eva', unit_id: uA2 }], source: 'correção' }); assert.equal(up.changed, 2);
  await w.db.sql("update resident_import_entries set email='editado@x.invalid', updated_at=clock_timestamp()+interval '1 second' where full_name='Eva'");
  const r = await w.act(sindA, 'import', 'revert', { id: up.id });
  assert.equal(r.state, 'parcial'); assert.deepEqual(r.kept.map((k) => k.name), ['Eva']);
  assert.equal((await w.one("select phone from resident_import_entries where full_name='Ana Souza' and unit_id=$1", [uA])).phone, '+5511988880001', 'valor anterior volta');
  assert.equal((await w.act(sindA, 'import', 'revert', { id: c.id })).state, 'revertido'); assert.equal(await count(), 1);
  await denied(w.act(porA, 'import', 'preview', { rows }));
});

item(['PP-03', 'PP-31', 'PP-33'], 'mesma unidade em torres distintas leva ao posto certo; trajeto não autorizado é negado com motivo sem dados de morador', async () => {
  const w = await world(); const { sindA, porA, uA, uA2, A } = w;
  const S = async (name, kind, extra = {}) => (await w.act(sindA, 'sites', 'sector_save', { name, kind, ...extra })).id, P = async (name) => (await w.act(sindA, 'sites', 'post_save', { name })).id;
  const ta = await S('Torre A', 'torre', { responsible: porA }), tb = await S('Rua das Flores', 'rua'), loja = await S('Lojas', 'comercial'), g1 = await P('Guarita Norte'), g2 = await P('Guarita Sul');
  await w.act(sindA, 'sites', 'link_units', { sector_id: ta, units: [uA] }); await w.act(sindA, 'sites', 'link_units', { sector_id: tb, units: [uA2], situation: 'obra' });
  await w.act(sindA, 'sites', 'link_post', { sector_id: ta, post_id: g1 }); await w.act(sindA, 'sites', 'link_post', { sector_id: tb, post_id: g2 });
  const a = await w.view(porA, 'sites', { unit_id: uA, post_id: g1 }), b = await w.view(porA, 'sites', { unit_id: uA2, post_id: g1 });
  assert.equal(a.sector, 'Torre A'); assert.equal(a.responsible, 'pa'); assert.equal(a.posts[0].name, 'Guarita Norte'); assert.equal(a.route.ok, true);
  assert.equal(b.sector, 'Rua das Flores'); assert.equal(b.posts[0].name, 'Guarita Sul'); assert.equal(b.situation, 'obra'); assert.equal(b.route.ok, false);
  assert.match(b.route.reason, /Guarita Sul/); assert.doesNotMatch(b.route.reason, /101|ma2|morador/i);
  // Exceção vigente libera e a negativa explícita vence.
  await w.act(sindA, 'sites', 'route_save', { post_id: g1, sector_id: tb, allow: true, reason: 'Obra na guarita sul' }); assert.equal((await w.view(porA, 'sites', { unit_id: uA2, post_id: g1 })).route.ok, true);
  await w.act(sindA, 'sites', 'route_save', { post_id: g1, sector_id: tb, allow: false, reason: 'Interdição temporária' }); assert.equal((await w.view(porA, 'sites', { unit_id: uA2, post_id: g1 })).route.ok, false);
  await denied(w.act(porA, 'sites', 'sector_save', { name: 'X', kind: 'rua' }));
  // Setor de outro condomínio nunca é aceito.
  const uB = w.uB; const r = await w.act(sindA, 'sites', 'link_units', { sector_id: loja, units: [uB] }); assert.equal(r.linked, 0);
  assert.equal((await w.one('select id from units where id=$1', [uA])).id, uA); void A;
});

item('PP-04', 'troca de ocupante: encerra só o vínculo afetado e o novo não vê o histórico anterior', async () => {
  const w = await world(); const { db, sindA, porA, morA, A, uA, uA2 } = w;
  await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [A, uA2, morA]);       // proprietário de duas unidades
  const inq = await w.member(A, 'morador', 'inq@pm.invalid', uA);
  await w.act(sindA, 'occupancy', 'assign', { unit_id: uA, user_id: morA, role: 'proprietario' }); await w.act(sindA, 'occupancy', 'assign', { unit_id: uA, user_id: inq, role: 'inquilino', responsible: true });
  const pass = await db.rpc(inq, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Tia Rosa' }), own = await db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Primo' });
  await db.sql("insert into resident_contacts (tenant_id,unit_id,user_id,name,email) values ($1,$2,$3,'Inquilino','inq@pm.invalid')", [A, uA, inq]);
  const cond = await w.member(A, 'morador', 'cuid@pm.invalid', uA2);
  const del = await w.act(inq, 'occupancy', 'delegate', { unit_id: uA, email: 'cuid@pm.invalid', scopes: ['encomendas'], ends_at: new Date(Date.now() + 5 * 864e5).toISOString() });
  await db.sql(`insert into packages (tenant_id, unit_id, status, carrier, idempotency_key, received_at, picked_up_at, picked_up_by_name, pickup_method)
    values ($1,$2,'RETIRADA','Correios','antiga-0001', now()-interval '3 days', now()-interval '2 days','Inquilino','qr')`, [A, uA]);
  assert.equal((await db.rpc(inq, 'resident_history', { p_tenant: A })).length, 1);
  await denied(w.act(porA, 'occupancy', 'end', { unit_id: uA, user_id: inq, reason: 'Fim' }));
  const r = await w.recent(sindA, 'occupancy', 'end', { unit_id: uA, user_id: inq, reason: 'Fim do contrato' });
  assert.equal(r.passes_revoked, 1); assert.equal(r.delegations_revoked, 1);
  assert.equal((await w.one('select status s from visitor_passes where id=$1', [pass.id])).s, 'revoked'); assert.equal((await w.one('select status s from visitor_passes where id=$1', [own.id])).s, 'active', 'convite do proprietário continua');
  assert.equal((await w.one('select active a from resident_contacts where user_id=$1', [inq])).a, false); await denied(db.rpc(inq, 'resident_home', { p_tenant: A }));
  assert.equal((await db.rpc(morA, 'resident_profile', { p_tenant: A })).units.length, 2, 'proprietário mantém as duas unidades');
  assert.equal((await w.one('select revoked_at r from unit_delegations where id=$1', [del.id])).r !== null, true);
  await new Promise((s) => setTimeout(s, 30));
  const novo = await w.member(A, 'morador', 'novo@pm.invalid', uA);
  assert.equal((await db.rpc(novo, 'resident_history', { p_tenant: A })).length, 0); assert.equal((await db.as(novo, 'select id from packages')).length, 0, 'leitura direta também');
  assert.deepEqual((await db.rpc(novo, 'visitor_list', { p_tenant: A, p_unit: uA })).passes.map((p) => p.visitor_name), []);
  assert.equal((await db.rpc(morA, 'resident_history', { p_tenant: A })).length, 1, 'quem já era da unidade continua vendo');
  // Vigência com fim: o ciclo encerra sozinho.
  await w.act(sindA, 'occupancy', 'assign', { unit_id: uA2, user_id: cond, role: 'cuidador', ends_at: new Date(Date.now() + 3600e3).toISOString() });
  db.setNow(new Date(Date.now() + 2 * 3600e3).toISOString()); assert.equal((await w.tick()).tick_occupancy, 1); db.setNow(null);
  await denied(db.rpc(cond, 'resident_home', { p_tenant: A }));
});

item('transversal', 'credencial derivada com duas origens só cai quando as duas acabam', async () => {
  const w = await world(); const { db, A, uA, porA } = w; const a = uuid(), b = uuid();
  await db.sql("select set_config('request.jwt.claim.sub',$1,false)", [porA]);
  const g = (await db.sql("select app.grant_pass($1,$2,'Montador','prestador',now(),now()+interval '2 days',2,'booking',$3) r", [A, uA, a]))[0].r;
  await db.sql("insert into pass_origins (tenant_id,pass_id,origin_type,origin_id) values ($1,$2,'work_order',$3)", [A, g.pass_id, b]);
  await db.sql("select app.end_origin($1,'booking',$2)", [A, a]); assert.equal((await w.one('select status s from visitor_passes where id=$1', [g.pass_id])).s, 'active');
  await db.sql("select app.end_origin($1,'work_order',$2)", [A, b]); assert.equal((await w.one('select status s from visitor_passes where id=$1', [g.pass_id])).s, 'revoked');
});
