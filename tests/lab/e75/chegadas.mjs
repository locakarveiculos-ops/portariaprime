// Cenário fictício de S2, S3, S5 e S8. ctx = o mesmo de seedOps (act, recent, view, u, p, emails, parcels, camera).
import { at, DAY } from '../ops-seed.mjs';

const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const GUIDE = { entrance: 'Portão azul da Rua das Flores, 1200', landmark: 'Em frente à padaria', steps: 'Pare antes da cancela.\nIdentifique-se no interfone e mostre o convite.\nSiga pela calçada à direita até o hall.', accessible: 'Há rampa à esquerda do portão e campainha baixa. A portaria ajuda com a porta e o elevador.' };
export async function seed(ctx, step) {
  const { act, view, u, emails, done } = ctx, sind = (...x) => act('sind', ...x), por = (...x) => act('por', ...x), mor = (...x) => act('mor', ...x);
  await step('guia_chegada', async () => {
    const { norte, sul, g1, g2 } = done.setores, one = async (d) => { const g = await sind('arrival_guide', 'guide_save', { ...GUIDE, ...d }); await sind('arrival_guide', 'guide_approve', { id: g.id, checked: true }); return g.id; };
    await one({ sector_id: norte, post_id: g1 }); await one({ sector_id: sul, post_id: g1, entrance: 'Portão azul da Rua das Flores, durante a obra' }); await sind('arrival_guide', 'guide_save', { ...GUIDE, sector_id: sul, post_id: g2, entrance: 'Portão verde da Avenida Central' }); await por('arrival_guide', 'mark', { kind: 'ligacao' });
  });
  await step('reunioes', async () => {
    const c = done.empresas.clinica, host = (await sind('companies', 'person_add', { company_id: c, name: 'João Silva', role: 'responsavel', email: emails.mor })).id;
    const a = await por('meeting_desk', 'draft', { company_id: c, title: 'Visita de fornecedores', host_id: host, starts_at: soon(0.5), ends_at: soon(3), took_seconds: 95, rows: [{ name: 'Ana Fornecedora', org: 'Insumos Exemplo' }, { name: 'Beto Fornecedor', org: 'Insumos Exemplo' }, { name: 'Cida Consultora' }] }), { secret } = await mor('meeting_desk', 'approve', { id: a.id });
    const v = await por('visit_desk', 'qr', { qr: secret[0].qr }); await por('visit_desk', 'qr', { qr: secret[1].qr }); const people = (await view('por', 'meeting_desk')).items.find((m) => m.id === a.id).people; await por('meeting_desk', 'badge', { id: a.id, person_id: people[0].id }); await por('visit_desk', 'exit', { id: v.id });
    await por('meeting_desk', 'draft', { company_id: c, title: 'Treinamento da equipe', host_id: host, starts_at: at(2, 14), ends_at: at(2, 17), took_seconds: 60, rows: ['Davi Aluno', 'Elisa Aluna', 'Fábio Aluno', 'Gina Aluna'].map((name) => ({ name, org: 'Escola Exemplo' })) }); return { aprovada: a.id };
  });
  await step('calendario', async () => {
    const e = (uid, a, b, x = {}) => ({ uid, rid: '', seq: 0, status: 'confirmado', all_day: true, start: DAY(a), end: DAY(b), title: 'Reserva', ...x }), c = await mor('calendar_review', 'import', { unit_id: u.a101, name: 'Site de reservas', events: [e('r1', 10, 13), e('r3', 26, 28)] }), send = (events) => mor('calendar_review', 'import', { calendar_id: c.id, events });
    for (const r of (await view('mor', 'calendar_review')).reviews) await mor('calendar_review', 'accept', { id: r.id, guests: ['Lia Hóspede'] }); await send([e('r1', 10, 15, { seq: 1 }), e('r3', 26, 28, { seq: 1, status: 'cancelado' }), e('r2', 18, 21), e('r4', 5, 8)]); return { calendario: c.id };
  });
  await step('credencial', async () => {
    const order = async (title, place) => { const o = (await sind('maintenance', 'open', { title })).id; await sind('maintenance', 'quote', { id: o, supplier_id: s, amount_cents: 20000 }); await sind('maintenance', 'approve', { id: o, quote_id: (await view('sind', 'maintenance')).orders.find((x) => x.id === o).quotes[0].id }); return { order_id: o, place }; }, s = (await sind('maintenance', 'supplier_save', { name: 'Bombas Exemplo' })).id;
    const a = await order('Revisar bomba da piscina', 'Casa de bombas'), b = await order('Trocar lâmpadas da garagem', 'Garagem, 1º subsolo'); await order('Pintar faixa da doca', 'Doca 1');
    const c = await por('task_credential', 'request', { ...a, unit_id: u.a101, person: 'Nilo Técnico', doc4: '4321', from: soon(-0.5), until: soon(5) }); await sind('task_credential', 'approve', { id: c.id }); await por('task_credential', 'request', { ...b, unit_id: u.a101, person: 'Olga Eletricista', from: at(1, 9), until: at(1, 12) }); return { ordem: a.order_id };
  });
}

// Disputas em conexões independentes (PostgreSQL real): lista de [nome, async (w) => {...}], w = condo() de stack-world.mjs.
const race = async (calls) => { const r = await Promise.allSettled(calls.map((f) => f())); return { ok: r.filter((x) => x.status === 'fulfilled').map((x) => x.value), no: r.filter((x) => x.status === 'rejected').map((x) => x.reason.message) }; };
const sole = (r, why, label) => { if (r.ok.length !== 1 || r.no.some((m) => !why.test(m))) throw new Error(`${label}: ${r.ok.length} venceram (${r.no.join(' | ')})`); };
const order = async (w) => { const s = (await w.act(w.sind, 'maintenance', 'supplier_save', { name: 'Bombas Exemplo' })).id, o = (await w.act(w.sind, 'maintenance', 'open', { title: 'Revisar bomba' })).id; await w.act(w.sind, 'maintenance', 'quote', { id: o, supplier_id: s, amount_cents: 100 }); await w.act(w.sind, 'maintenance', 'approve', { id: o, quote_id: (await w.view(w.sind, 'maintenance')).orders.find((x) => x.id === o).quotes[0].id }); return { order_id: o, unit_id: w.u.a101, place: 'Casa de bombas', person: 'Nilo Técnico', from: soon(-0.5), until: soon(4) }; };
export const DISPUTES = [
  ['S8 · duas pessoas pedem o profissional da mesma ordem: um pedido vivo', async (w) => { const d = await order(w); sole(await race([w.por, w.por2, w.sind, w.por].map((by, i) => () => w.act(by, 'task_credential', 'request', { ...d, person: `Técnico ${'ABCD'[i]}` }))), /já tem|igual|conflito/i, 'pedido'); }],
  ['S8 · autorizar e trocar ao mesmo tempo: o substituído nunca fica com convite ativo', async (w) => {
    for (let i = 0; i < 5; i++) { const d = await order(w), c = await w.act(w.por, 'task_credential', 'request', d), r = await Promise.allSettled([w.act(w.sind, 'task_credential', 'approve', { id: c.id }), w.act(w.por, 'task_credential', 'swap', { id: c.id, person: 'Olga Técnica', reason: 'Troca de turno' })]); if (r[1].status !== 'fulfilled') throw new Error(r[1].reason.message); if (r[0].status === 'fulfilled') { const x = await race([() => w.act(w.por, 'visit_desk', 'qr', { qr: r[0].value.secret[0].qr })]); if (x.ok.length) throw new Error('convite do substituído entrou'); } }
  }],
  ['S3 · dois responsáveis aprovam a mesma reunião: um convite por pessoa', async (w) => {
    const c = (await w.act(w.sind, 'companies', 'company_save', { name: `Alfa ${Date.now()}` })).id; await w.act(w.sind, 'companies', 'room_add', { company_id: c, unit_id: w.u.a102 }); const h = (await w.act(w.sind, 'companies', 'person_add', { company_id: c, name: 'João', role: 'funcionario', email: w.mor.email })).id; await w.act(w.sind, 'companies', 'person_add', { company_id: c, name: 'Luciana', role: 'responsavel', email: w.mor2.email });
    const m = await w.act(w.por, 'meeting_desk', 'draft', { company_id: c, title: 'Reunião', host_id: h, starts_at: soon(1), ends_at: soon(2), rows: [{ name: 'Ana Um' }, { name: 'Bia Dois' }] }); sole(await race([w.mor, w.mor2, w.mor, w.mor2].map((by) => () => w.act(by, 'meeting_desk', 'approve', { id: m.id }))), /aguardando/i, 'aprovação');
  }],
  ['S5 · a mesma mudança aceita duas vezes: uma estadia', async (w) => {
    await w.act(w.sind, 'lodging', 'rules_save', { allowed: true, needs_approval: false, max_guests: 4, max_nights: 20 }); await w.act(w.mor, 'calendar_review', 'import', { unit_id: w.u.a101, name: 'Site', events: [{ uid: `r-${Date.now()}`, all_day: true, start: DAY(40), end: DAY(42), title: 'Reserva' }] }); const r = (await w.view(w.mor, 'calendar_review')).reviews.find((x) => x.state === 'pendente');
    sole(await race(Array.from({ length: 4 }, () => () => w.act(w.mor, 'calendar_review', 'accept', { id: r.id, guests: ['Lia Hóspede'] }))), /já foi tratada/i, 'aceite');
  }],
  ['S2 · gerar o guia duas vezes ao mesmo tempo: só o último link abre', async (w) => {
    const s = (await w.act(w.sind, 'sites', 'sector_save', { name: `Torre ${Date.now()}`, kind: 'torre' })).id, g = (await w.act(w.sind, 'sites', 'post_save', { name: `Guarita ${Date.now()}`, kind: 'guarita' })).id; await w.act(w.sind, 'sites', 'link_units', { sector_id: s, units: [w.u.a101] }); await w.act(w.sind, 'sites', 'link_post', { sector_id: s, post_id: g }); const t = await w.act(w.sind, 'arrival_guide', 'guide_save', { ...GUIDE, sector_id: s, post_id: g }); await w.act(w.sind, 'arrival_guide', 'guide_approve', { id: t.id, checked: true });
    const p = await w.mor.rpc('visitor_pass_create', { p_tenant: w.T, p_unit: w.u.a101, p_name: 'Vera Visita', p_kind: 'visita', p_valid_until: soon(5), p_max_uses: 1 }), r = await race(Array.from({ length: 4 }, () => () => w.act(w.mor, 'arrival_guide', 'link', { pass_id: p.id }))); const open = (await Promise.all(r.ok.map((x) => w.mor.rpc('arrival_guide_open', { p_slug: w.slug, p_token: x.secret })))).filter((x) => x.ok); if (open.length !== 1) throw new Error(`${open.length} links abertos`);
  }],
];
