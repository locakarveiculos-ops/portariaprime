import { world, item, denied, assert } from './ops-fixture.mjs';

const H = 3600e3, iso = (ms) => new Date(ms).toISOString();

item('PP-32', 'recepção vê só a própria empresa; duas empresas na mesma sala em horários distintos; crachá curto; encerrar locação revoga tudo', async () => {
  const w = await world(); const { db, A, uA, uA3, sindA, porA, morA, view, act, member } = w;
  const r1 = await member(A, 'morador', 'rec1@pm.invalid'), r2 = await member(A, 'morador', 'rec2@pm.invalid');
  const [c1, c2] = [(await act(sindA, 'companies', 'company_save', { name: 'Alfa Ltda' })).id, (await act(sindA, 'companies', 'company_save', { name: 'Beta SA' })).id];
  await act(sindA, 'companies', 'room_add', { company_id: c1, unit_id: uA3, weekdays: [1, 2, 3], time_from: '08:00', time_until: '12:00' });
  await denied(act(sindA, 'companies', 'room_add', { company_id: c2, unit_id: uA3, weekdays: [3, 4], time_from: '11:00', time_until: '15:00' }), /mesmo horário/);
  await act(sindA, 'companies', 'room_add', { company_id: c2, unit_id: uA3, weekdays: [1, 2, 3], time_from: '12:00', time_until: '18:00' });
  await denied(act(sindA, 'companies', 'person_add', { company_id: c1, name: 'Sem Conta', role: 'recepcao' }), /conta/);
  const p1 = await act(sindA, 'companies', 'person_add', { company_id: c1, name: 'Recepção Um', role: 'recepcao', email: 'rec1@pm.invalid' }); await act(sindA, 'companies', 'person_add', { company_id: c2, name: 'Recepção Dois', role: 'recepcao', email: 'rec2@pm.invalid' });
  await denied(view(morA, 'companies'), /Sem empresa/); await denied(act(r1, 'companies', 'expect', { company_id: c2, name: 'Invasor', until: iso(Date.now() + H) }), /não encontrada/); await denied(act(r1, 'companies', 'person_add', { company_id: c1, name: 'Colega' }), /responsável/);
  const v = await act(r1, 'companies', 'expect', { company_id: c1, name: 'Cliente Alfa', until: iso(Date.now() + 4 * H) }), v2 = await act(r1, 'companies', 'expect', { company_id: c1, name: 'Cliente Tardio', until: iso(Date.now() + 4 * H) }); await act(r2, 'companies', 'expect', { company_id: c2, name: 'Cliente Beta', until: iso(Date.now() + 4 * H) });
  assert.equal((await act(porA, 'visit_desk', 'qr', { qr: v.qr })).state, 'dentro', 'convite da recepção vale sem vínculo de morador');
  const mine = await view(r1, 'companies'); assert.deepEqual(mine.items.map((x) => x.name), ['Alfa Ltda']); assert.deepEqual(mine.visits.map((x) => x.name), ['Cliente Alfa']); assert.doesNotMatch(JSON.stringify(mine), /Beta/); assert.deepEqual(mine.units, []);
  const b = await act(r1, 'companies', 'badge', { company_id: c1, holder: 'Cliente Alfa' }); await denied(act(r2, 'companies', 'badge_return', { id: b.id }), /não encontrado/); await denied(act(r1, 'companies', 'badge', { company_id: c1, holder: 'Longo Prazo', valid_until: iso(Date.now() + 200 * 24 * H) }), /permitido/);
  const b2 = await act(r1, 'companies', 'badge', { company_id: c1, holder: 'Outro' }); assert.equal((await act(r1, 'companies', 'badge_lost', { id: b2.id })).state, 'perdido');
  const e = await w.recent(sindA, 'companies', 'company_end', { company_id: c1, reason: 'Fim do contrato de locação' }); assert.equal(e.passes_revoked, 1); assert.equal(e.badges_revoked, 1);
  await denied(act(porA, 'visit_desk', 'qr', { qr: v2.qr }), /revogado/); await denied(view(r1, 'companies'), /Sem empresa/); assert.equal((await view(r2, 'companies')).expected.length, 1, 'outra empresa intacta');
  assert.equal((await db.sql('select count(*)::int n from unit_memberships where unit_id=$1', [uA3]))[0].n, 0, 'recepção não vira moradora'); assert(p1 && uA);
});

item('PP-34', 'temporada só com regra do condomínio; hóspede não vira morador; cancelar, sair ou mudar datas mata a credencial antiga', async () => {
  const w = await world(); const { db, A, uA, sindA, porA, morA, morA2, view, act } = w; const day = (n) => new Date(Date.now() + n * 24 * H).toISOString().slice(0, 10);
  const open = (extra = {}, who = morA) => act(who, 'lodging', 'open', { unit_id: uA, checkin: day(-1), checkout: day(3), guests: ['Hugo Hóspede', 'Iara Acompanhante'], ...extra });
  await denied(open(), /não habilitou/); await denied(act(morA, 'lodging', 'rules_save', { allowed: true })); await act(sindA, 'lodging', 'rules_save', { allowed: true, max_guests: 3, max_nights: 10, checkin: '14:00', checkout: '12:00' });
  await denied(open({ guests: ['A1', 'B2', 'C3', 'D4'] }), /1 a 3/); await denied(open({}, morA2), /unidade/);
  const s = await open(); assert.equal(s.state, 'pendente'); assert.deepEqual(s.secret, []); await denied(open(), /já tem estadia/); await denied(act(morA, 'lodging', 'approve', { id: s.id }));
  await act(sindA, 'lodging', 'approve', { id: s.id }); const q1 = (await act(morA, 'lodging', 'issue', { id: s.id })).secret; assert.equal(q1.length, 2);
  const i = await act(porA, 'visit_desk', 'qr', { qr: q1[0].qr }); assert.equal(i.state, 'dentro'); await act(porA, 'visit_desk', 'exit', { id: i.id }); assert.equal((await act(porA, 'visit_desk', 'qr', { qr: q1[0].qr })).state, 'dentro', 'volta durante a estadia');
  const ch = await act(morA, 'lodging', 'change', { id: s.id, checkout: day(5) }); assert.deepEqual([ch.state, ch.secret], ['pendente', []], 'data nova volta para aprovação'); await denied(act(porA, 'visit_desk', 'qr', { qr: q1[1].qr }), /revogado/); await denied(act(morA, 'lodging', 'issue', { id: s.id }), /aguarda aprovação/); await act(sindA, 'lodging', 'approve', { id: s.id }); const q2 = (await act(morA, 'lodging', 'issue', { id: s.id })).secret; assert.equal((await act(porA, 'visit_desk', 'qr', { qr: q2[1].qr })).state, 'dentro');
  assert.equal((await db.sql("select count(*)::int n from tenant_memberships m join profiles p on p.id=m.user_id where p.full_name ilike 'hugo%'"))[0].n, 0); assert.equal((await db.sql('select count(*)::int n from unit_memberships where unit_id=$1', [uA]))[0].n, 1);
  assert.equal((await view(morA2, 'lodging')).items.length, 0); const g = (await view(porA, 'lodging')).items[0].guests.find((x) => !x.responsible); await act(morA, 'lodging', 'guest_remove', { id: s.id, guest_id: g.id }); await denied(act(porA, 'visit_desk', 'qr', { qr: q2[1].qr }), /revogado/);
  assert.equal((await act(morA, 'lodging', 'cancel', { id: s.id })).passes_revoked, 1); await denied(act(porA, 'visit_desk', 'qr', { qr: q2[0].qr }), /revogado/);
  const n = await open({ checkin: day(0), checkout: day(1) }); await act(sindA, 'lodging', 'approve', { id: n.id }); const q3 = (await act(morA, 'lodging', 'issue', { id: n.id })).secret; db.setNow(iso(Date.now() + 3 * 24 * H)); await denied(act(porA, 'visit_desk', 'qr', { qr: q3[0].qr }), /expirado/); db.setNow(null); assert(A);
});
