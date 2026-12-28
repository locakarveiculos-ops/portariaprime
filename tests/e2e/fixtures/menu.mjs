/** Abre os grupos recolhidos do menu: com muitos módulos ligados, só os do atendimento começam abertos. */
export async function openGroups(menu) {
  const closed = menu.locator('nav button[aria-expanded="false"]:visible'); // no menu compacto os grupos já mostram tudo
  while (await closed.count()) await closed.first().click();
}

/**
 * Abre um destino pelo menu da portaria ou do síndico, como a pessoa faz: lateral no computador, "Mais" no celular
 * e o grupo aberto quando está recolhido. Substitui o clique nas antigas abas internas de Visitantes.
 */
export async function openFromMenu(p, name) {
  await p.locator('main h1').first().waitFor();
  const more = p.getByRole('button', { name: 'Mais: abrir menu' }), drawer = await more.isVisible();
  if (drawer) await more.click();
  const menu = drawer ? p.getByRole('dialog', { name: 'Menu', exact: true }) : p.getByRole('complementary');
  await menu.waitFor(); await openGroups(menu);
  await menu.getByRole('link', { name, exact: true }).click();
  await p.locator('main').getByRole('heading', { level: 1, name, exact: true }).waitFor();
}
