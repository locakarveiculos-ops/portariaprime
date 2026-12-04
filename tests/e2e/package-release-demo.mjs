import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const app = process.env.APP || 'http://127.0.0.1:3024';
assert.equal(new URL(app).hostname, '127.0.0.1');
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const ctx = await browser.newContext({ viewport: { width:390, height:844 }, serviceWorkers:'block' });
  await ctx.route('**/*', r => new URL(r.request().url()).origin === app ? r.continue() : r.abort());
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const start = new Date('2026-12-04T12:00:00Z');
  await page.clock.install({ time:start });
  await page.clock.setFixedTime(start);
  await page.goto(`${app}/c/demonstracao/totem-equipe?perfil=porteiro`);
  await page.getByRole('button',{name:'Entregar ao morador'}).waitFor();
  const id = await page.evaluate(async () => {
    const { HANDLERS } = await import('/src/demo/rpc.ts');
    const { store, IDS } = await import('/src/demo/store.ts');
    const unit = store.s.memberships.find(m=>m.user_id===IDS.MORADOR && m.unit_id).unit_id;
    return HANDLERS.receive_and_store({p_unit:unit,p_carrier:'Transportadora Prazo',p_courier:'Teste',p_received_by_name:'Portaria',p_idempotency_key:'e2e-prazo'}).id;
  });
  await page.goto(`${app}/c/demonstracao/inicio?perfil=morador`);
  await page.getByRole('heading',{name:/para retirar|aguardando retirada/}).first().waitFor();
  const item = page.getByRole('list',{ name:'Encomendas para retirar' }).getByText(/^Transportadora Prazo\s+#/).first();
  assert.equal(await item.count(),0);
  const query = () => page.evaluate(async id => {
    const { HANDLERS } = await import('/src/demo/rpc.ts');
    let qr=false; try { qr=!!HANDLERS.issue_pickup_token({p_package:id}).token; } catch {}
    return [qr,HANDLERS.my_notifications({}).items.some(n=>n.package_id===id)];
  },id);
  await page.clock.setFixedTime(new Date(+start+3599999));
  assert.deepEqual(await query(),[false,false]);
  await page.clock.setFixedTime(new Date(+start+3600000));
  assert.deepEqual(await query(),[true,true]);
  await page.clock.fastForward(31000);
  await item.waitFor();
  assert.deepEqual(errors,[]);
  console.log('OK: antes e após uma hora, QR, central e atualização da tela sem recarga.');
} finally { await browser.close(); }
