import { world, item, denied, assert } from './ops-fixture.mjs';

/** Encomenda aguardando na portaria, com ou sem estante. */
const stock = async (w) => {
  const { db, A, uA, sindA, porA } = w; const loc = (await db.sql('select id from concierge_locations where tenant_id=$1', [A]))[0].id;
  const shelf = async (code) => (await db.as(sindA, 'insert into storage_locations (tenant_id, concierge_location_id, code, capacity) values ($1,$2,$3,50) returning id', [A, loc, code]))[0].id;
  const [s1, s2] = [await shelf('A1'), await shelf('B1')];
  const receive = async (shelfId = s1, unit = uA) => (await db.rpc(porA, 'receive_and_store', { p_tenant: A, p_idempotency_key: crypto.randomUUID(), p_unit: unit, p_tracking: null, p_carrier: 'Correios', p_recipient: null, p_notes: null, p_storage_location: shelfId, p_courier: 'Entregador Teste' })).id;
  return { s1, s2, receive };
};

item('PP-11', 'contagem cega: esperado oculto, divergência abre tarefa única; etiqueta opaca e reimpressão com motivo', async () => {
  const w = await world(); const { db, porA, porB, view, act } = w; const { s1, s2, receive } = await stock(w);
  const [a, b, c] = [await receive(), await receive(), await receive(s2)];
  const la = await act(porA, 'inventory', 'label', { package_id: a }); assert.match(la.code, /^V[0-9A-F]{10}$/); assert(!a.toUpperCase().includes(la.code.slice(1, 7)), 'código não deriva do identificador');
  await denied(act(porA, 'inventory', 'label', { package_id: a }), /reimpressão/); const again = await act(porA, 'inventory', 'label', { package_id: a, reason: 'Etiqueta rasgada' }); assert.equal(again.code, la.code); assert.equal(again.prints, 2);
  assert.equal((await w.one("select count(*)::int n from audit_logs where action='ops.inventory.label'")).n, 2, 'toda impressão auditada');
  const lc = await act(porA, 'inventory', 'label', { package_id: c });
  const k = await act(porA, 'inventory', 'count_start', { shelf_id: s1 }); await denied(act(porA, 'inventory', 'count_start', { shelf_id: s1 }), /conflito/);
  let v = await view(porA, 'inventory'); assert.equal(v.shelves.find((x) => x.id === s1).registered, null, 'contagem cega não mostra o esperado'); assert.equal(v.counts[0].report, null);
  await act(porA, 'inventory', 'count_read', { id: k.id, code: la.code }); assert.equal((await act(porA, 'inventory', 'count_read', { id: k.id, code: la.code })).repeated, true);
  await act(porA, 'inventory', 'count_read', { id: k.id, code: lc.code }); await act(porA, 'inventory', 'count_read', { id: k.id, code: 'BR999999999' });
  const r = await act(porA, 'inventory', 'count_close', { id: k.id }); assert.equal(r.state, 'divergente'); assert.equal(r.missing.length, 1); assert.equal(r.elsewhere.length, 1); assert.deepEqual(r.unknown, ['BR999999999']);
  assert.equal((await w.one("select count(*)::int n from ops_tasks where ref_type='count' and state='aberta'")).n, 1);
  const k2 = await act(porA, 'inventory', 'count_start', { shelf_id: s2 }); await act(porA, 'inventory', 'count_read', { id: k2.id, code: lc.code }); assert.equal((await act(porA, 'inventory', 'count_close', { id: k2.id })).state, 'conferida');
  await denied(view(porB, 'inventory')); assert(b);
});

item('PP-11', 'armário: confirma só com abrir e fechar no prazo; sem confirmação a entrega segue pendente e vira retirada assistida', async () => {
  const w = await world(); const { db, porA, sindA, view, act, tick } = w; const { receive } = await stock(w); const [a, b] = [await receive(), await receive()];
  await act(sindA, 'inventory', 'locker_save', { name: 'Armário térreo', doors: 2 }); const doors = (await view(porA, 'inventory')).lockers[0].doors;
  const s = await act(porA, 'inventory', 'locker_store', { package_id: a, door_id: doors[0].id }); assert.equal(s.state, 'pendente'); await denied(act(porA, 'inventory', 'locker_store', { package_id: b, door_id: doors[0].id }), /indisponível/);
  assert.equal((await act(porA, 'inventory', 'locker_simulate', { id: s.id, signal: 'fechada' })).state, 'fora_de_ordem', 'fechou sem abrir não confirma');
  await act(porA, 'inventory', 'locker_simulate', { id: s.id, signal: 'aberta' }); assert.equal((await act(porA, 'inventory', 'locker_simulate', { id: s.id, signal: 'fechada' })).state, 'confirmada');
  assert.equal((await act(porA, 'inventory', 'locker_simulate', { id: s.id, signal: 'fechada' })).state, 'descartado', 'retorno repetido não age de novo');
  const o = await act(porA, 'inventory', 'locker_open', { package_id: a }); await act(porA, 'inventory', 'locker_simulate', { id: o.id, signal: 'aberta' });
  db.setNow(new Date(Date.now() + 3 * 60e3).toISOString()); assert.equal((await act(porA, 'inventory', 'locker_simulate', { id: o.id, signal: 'fechada' })).state, 'descartado', 'retorno atrasado não confirma'); assert.equal((await tick()).tick_lockers, 1); assert.equal((await tick()).tick_lockers, 0); db.setNow(null);
  assert.equal((await w.one('select status from packages where id=$1', [a])).status, 'ARMAZENADA', 'entrega continua pendente'); const v = await view(porA, 'inventory'); assert.equal(v.ops[0].state, 'sem_confirmacao'); assert.equal(v.lockers[0].doors[0].state, 'conferir');
  await denied(act(porA, 'inventory', 'locker_open', { package_id: a }), /assistida/); await act(porA, 'inventory', 'locker_assist', { id: o.id, found: 'fora', note: 'Compartimento vazio, morador presente' }); assert.equal((await view(porA, 'inventory')).lockers[0].doors[0].state, 'livre');
  await denied(act(sindA, 'inventory', 'locker_save', { name: 'Sem integração', doors: 1, driver: 'external' }), /integração/); await w.recent(sindA, 'integrations', 'create', { name: 'Armário da portaria', kind: 'armario' }); await act(sindA, 'inventory', 'locker_save', { name: 'Armário externo', doors: 1, driver: 'external' }); const ext = (await view(porA, 'inventory')).lockers.find((k) => k.driver === 'external').doors[0]; const x = await act(porA, 'inventory', 'locker_store', { package_id: b, door_id: ext.id }); assert.deepEqual((await w.one("select payload from domain_events where event_type='locker.requested.v1'")).payload, { operation_id: x.id, door: '01', kind: 'guardar' }, 'pedido sai para o adaptador, sem dado do morador'); await denied(act(porA, 'inventory', 'locker_simulate', { id: x.id, signal: 'aberta' }), /simulado/);
});

item('PP-16', 'chave emprestada fica indisponível; plantão mostra quem recebeu; atraso avisa sem citar a unidade; perda e achado com recibo', async () => {
  const w = await world(); const { db, uA, porA, porA2, morA, view, act, tick } = w;
  const k = await act(porA, 'custody', 'item_save', { kind: 'chave', code: 'C-12', name: 'Salão de festas', unit_id: uA }); await denied(act(porA, 'custody', 'item_save', { kind: 'chave', code: 'c-12', name: 'Cópia' }), /conflito/);
  const due = new Date(Date.now() + 3600e3).toISOString(); const pair = await Promise.allSettled([porA, porA2].map((p) => act(p, 'custody', 'lend', { id: k.id, person: 'Paulo Zelador', condition: 'Com chaveiro azul', due_at: due })));
  assert.equal(pair.filter((x) => x.status === 'fulfilled').length, 1); await denied(act(porA, 'custody', 'lend', { id: k.id, person: 'Outro', condition: 'Boa', due_at: due }), /indisponível/);
  const h = (await view(porA2, 'handover')).items.find((i) => i.kind === 'chave'); assert.match(h.title, /C-12 com Paulo Zelador/);
  db.setNow(new Date(Date.now() + 2 * 3600e3).toISOString()); assert.equal((await tick()).tick_custody, 1); assert.equal((await tick()).tick_custody, 0, 'um alerta por atraso'); const al = await w.one("select * from ops_alerts where kind='custody.late'"); assert.match(al.title, /C-12/); assert.doesNotMatch(JSON.stringify([al.title, al.data]), /101|Bloco|Paulo/);
  const back = await act(porA2, 'custody', 'give_back', { id: k.id, condition: 'Sem o chaveiro' }); db.setNow(null); assert.match(back.receipt, /^C/); assert((await w.one("select resolved_at from ops_alerts where kind='custody.late'")).resolved_at);
  await act(porA, 'custody', 'lend', { id: k.id, person: 'Rita', condition: 'Boa', due_at: due }); await act(porA, 'custody', 'lost', { id: k.id, condition: 'Perdeu na rua' }); assert.equal((await view(porA, 'custody')).items[0].state, 'perdido'); assert.equal((await view(porA, 'custody')).history.length, 2);
  const f = await act(porA, 'custody', 'item_save', { kind: 'achado', name: 'Guarda-chuva preto', place: 'Hall' }); await denied(act(porA, 'custody', 'claim', { id: f.id, person: 'Lia', proof: 'x' }), /comprovou/); assert.equal((await act(porA, 'custody', 'claim', { id: f.id, person: 'Lia', proof: 'Descreveu a marca' })).state, 'entregue'); await denied(view(morA, 'custody'));
});

item('PP-17', 'ronda atrasada escala do supervisor ao substituto; QR de outra rota recusado; emergência não chama serviço externo; procedimento versionado', async () => {
  const w = await world(); const { db, porA, porA2, sindA, view, act, tick } = w;
  await act(sindA, 'alerts', 'duty_add', { user_id: porA, position: 1 }); await act(sindA, 'alerts', 'duty_add', { user_id: porA2, position: 2 });
  const tue = new Date(Date.now() + 7 * 864e5); tue.setUTCDate(tue.getUTCDate() + ((2 - tue.getUTCDay() + 7) % 7)); const tueAt = (h) => `${tue.toISOString().slice(0, 10)}T${h}:00Z`;
  db.setNow(tueAt('04:30'));      // 01h30 de uma terça futura: a janela 22h–6h começou na segunda
  const mk = (name) => act(sindA, 'patrol', 'route_save', { name, weekdays: [1], time_from: '22:00', time_until: '06:00', tolerance: 30, supervisor: porA2, points: [{ name: 'Garagem' }, { name: 'Cobertura', instruction: 'Conferir porta corta-fogo' }] });
  const r = await mk('Ronda noturna'), other = await mk('Ronda externa'); assert.equal(r.secret.length, 2); await denied(act(porA, 'patrol', 'route_save', { name: 'X' }));
  assert.equal((await tick()).tick_patrol, 2); assert.equal((await tick()).tick_patrol, 0); const a = await w.one("select * from ops_alerts where title like '%noturna%'"); assert.equal(a.assignee, porA2);
  db.setNow(tueAt('04:45')); assert((await tick()).escalated >= 1); assert((await w.one('select escalated_at from ops_alerts where id=$1', [a.id])).escalated_at, 'sem aceite: escala'); assert((await db.sql("select 1 from notifications where user_id=$1 and title='Alerta sem aceite'", [porA])).length >= 1);
  const x = await act(porA, 'patrol', 'start', { id: r.id }); assert((await w.one('select resolved_at from ops_alerts where id=$1', [a.id])).resolved_at); await denied(act(porA2, 'patrol', 'start', { id: r.id }), /já foi iniciada/);
  await denied(act(porA, 'patrol', 'check', { id: x.id, qr: other.secret[0].qr }), /não pertence/); await act(porA, 'patrol', 'check', { id: x.id, qr: r.secret[0].qr }); await denied(act(porA, 'patrol', 'check', { id: x.id, qr: r.secret[0].qr }), /conflito/);
  await denied(act(porA, 'patrol', 'finish', { id: x.id }), /não verificados/); const cob = (await view(porA, 'patrol')).routes.find((q) => q.id === r.id).points[1].id; await denied(act(porA, 'patrol', 'check', { id: x.id, point_id: cob }), /descreva/);
  await act(porA, 'patrol', 'check', { id: x.id, point_id: cob, ok: false, note: 'Porta sem fechar' }); assert.equal((await act(porA, 'patrol', 'finish', { id: x.id })).state, 'concluida'); assert((await db.sql("select 1 from ops_alerts where kind='patrol.finding'")).length === 1);
  const e = await act(porA, 'patrol', 'alarm', { what: 'Fumaça na garagem' }); assert.equal(e.external, false);
  const p = await act(sindA, 'patrol', 'procedure_save', { kind: 'incendio', title: 'Princípio de incêndio', steps: 'Acione o alarme local e evacue pela escada.', contacts: [{ name: 'Bombeiros', phone: '193' }] }); await act(sindA, 'patrol', 'procedure_save', { id: p.id, kind: 'incendio', title: 'Princípio de incêndio', steps: 'Acione o alarme local, evacue pela escada e ligue 193.' }); assert.equal((await view(porA, 'patrol')).procedures[0].version, 2); db.setNow(null);
});

item('PP-27', 'morador ausente e sem internet: sempre há alternativa humana, nunca liberação por falha', async () => {
  const w = await world(); const { db, A, uA, porA, porA2, sindA, view, act, tick } = w;
  assert.equal((await view(porA, 'unattended')).ready, false); assert((await view(porA, 'unattended')).gaps.length >= 4); await denied(act(porA, 'unattended', 'plan_save', {}));
  await act(sindA, 'alerts', 'duty_add', { user_id: porA2, position: 1, phone: '+5511999990000' });
  const pl = await act(sindA, 'unattended', 'plan_save', { fallback_phone: '1140000000', local_instructions: 'Use a senha local do zelador no quadro 2.', parcel_instructions: 'Entregas ficam no armário do hall, com foto.', accessible_instructions: 'Botão em braile à direita.', human_hours: 'Todos os dias, 6h às 22h', step_seconds: 30 }); assert.equal(pl.state, 'pronto');
  const c = await act(porA, 'unattended', 'start', { unit_id: uA, visitor: 'Leo Visitante', situation: 'sem_resposta' }); assert.equal(c.current.kind, 'morador'); assert.equal(c.released, false);
  let t = Date.now(); const kinds = [c.current.kind]; let last;
  for (let i = 0; i < 4; i++) { t += 31e3; db.setNow(new Date(t).toISOString()); await tick(); last = (await view(porA, 'unattended')).calls[0]; if (last.current) kinds.push(last.current.kind); }
  assert.deepEqual(kinds, ['morador', 'plantao', 'telefone', 'local']); assert.equal(last.state, 'sem_atendimento'); assert.equal(last.released, false); assert.equal((await w.one("select count(*)::int n from ops_alerts where kind='unattended.unanswered'")).n, 1);
  assert.equal((await w.one('select count(*)::int n from visitor_visits where tenant_id=$1', [A])).n, 0, 'nenhuma entrada criada'); assert.equal((await w.one('select count(*)::int n from access_commands where tenant_id=$1', [A])).n, 0, 'nenhum comando físico'); db.setNow(null);
  await act(porA2, 'unattended', 'answer', { id: c.id, outcome: 'Morador localizado por telefone' }); await denied(act(porA, 'unattended', 'answer', { id: c.id, outcome: 'De novo' }), /já atendido/);
  const off = await act(porA, 'unattended', 'start', { visitor: 'Sem Rede', situation: 'sem_internet' }); assert.equal(off.current.kind, 'telefone', 'sem internet começa pelo telefone, não pelo app'); assert.equal(off.current.phone, '1140000000');
});
