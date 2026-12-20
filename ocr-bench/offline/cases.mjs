// Tudo abaixo é fictício. Instantes UTC; vínculo válido em [início, fim).
export const cutoff = '2026-02-01T00:00:00Z';
const old = '2026-01-10T12:00:00Z', recent = '2026-02-10T12:00:00Z';
const people = [
  ['u5', '5', '23', 'Bruna Fictícia'], ['u15', '15', '23', 'Carla Modelo'],
  ['alpha', '12B', '23', 'Dora Ensaio'], ['alpha', '12B', '23', 'Eva Ensaio'],
  ['mirror', '23', '12B', 'Fábio Espelho'], ['zero', '7A', '03', 'Giovana Exemplo'],
  ['plain', '7A', '3', 'Helen Modelo'], ['other', '4A', '32', 'Iara Simulada'],
  ['hom1', '1', '11', 'João Sintético'], ['hom2', '2', '11', 'João Sintético'],
  ['moved', '9', '10', 'Katia Teste', null, cutoff], ['moved', '9', '10', 'Lara Teste', cutoff],
  ['long', '8', '41', 'Marta Lima Borges'], ['numeric', '128', '23', 'Nina Simulada'],
  ['two', '6B', '14', 'Olga Demo'], ['two', '6B', '14', 'Olga Demo'],
];
export const registry = [
  ...people.map(([unit,block,apt,name,from,until],i) => ({ tenant:'a', unit, block, apt, name, person:`p${i}`,from,until })),
  {tenant:'b',unit:'b15',block:'15',apt:'23',name:'Bruna Fictícia',person:'pB'},
  {tenant:'b',unit:'b12',block:'12B',apt:'23',name:'Dora Ensaio',person:'pC'},
];
// Nenhuma chave da referência é incluída nas regiões pré-decisão.
export const inputs = [], truth = new Map();
function add(id, flow, name, address, unit, person, opts={}) {
  const { tenant='a', at=recent, warnings=[], score=0.98, alternate, sender, image=true, retry=false } = opts;
  const lines=['DESTINATÁRIO',name,address,...(sender ? ['REMETENTE', sender] : [])].filter(Boolean);
  const read = { regions:lines.map((text,i)=>({ text, box:[0.05,0.1*i,0.95,0.1*i+0.06],score:text===address?score:0.98,
    ...(alternate && text===address ? {alt:{text:alternate,score:0.67,source:'simulada'}} : {}) })), barcodes:[], quality:{warnings} };
  inputs.push({ id, tenant, at, flow, read, image, retry, stage:'paddle_original' });
  if (unit) truth.set(`${tenant}:${id}`, {unit,person});
}
const s='individual', b='lote';
add('dev1',s,'Dora Ensaio','12B apto 23','alpha','p2',{at:old});
add('dev2',b,'Katia Teste','BL 9 AP 10','moved','p10',{at:old});
add('dev3',s,'Iara Simulada','4A 32','other','p7',{at:old});
add('dev4',b,null,null,null,null,{at:old,warnings:['blur']});
// Repetição que cruza a data de corte: deve continuar no desenvolvimento.
inputs.push({...inputs[0], at:recent,retry:true});
add('direct',s,'Dora Ensaio','12B apto 23','alpha','p2');
add('reverse',b,'Eva Ensaio','Apto 23 Bloco 12B','alpha','p3');
add('ambiguous',s,'Dora Ensaio','23 12B','alpha','p2');
add('uniqueSwap',b,'Iara Simulada','32 4A','other','p7');
add('uniqueSwap2',s,'Dora Ensaio','23 12B','b12','pC',{tenant:'b'});
add('missingOne',s,'Carla Modelo','Bloco 5 Apto 23','u15','p1');
add('extraOne',b,'Bruna Fictícia','Bloco 15 Apto 23','u5','p0');
add('both15',s,'Carla Modelo','Bloco 15 Apto 23','u15','p1');
add('both5',b,'Bruna Fictícia','Bloco 5 Apto 23','u5','p0');
add('otherTenant',b,'Bruna Fictícia','Bloco 15 Apto 23','b15','pB',{tenant:'b'});
add('homonyms',s,'João Sintético','Bloco 1 Apto 11','hom1','p8');
add('sameFlat',b,'Olga Demo','Bloco 6B Apto 14','two','p14');
add('partial',s,'Marta Lima','Bloco 8 Apto 41','long','p12');
add('newResident',b,'Lara Teste','BL 9 AP 10','moved','p11');
add('oldResident',s,'Katia Teste','BL 9 AP 10','moved',null);
add('noAddress',b,'Eva Ensaio',null,'alpha','p3');
add('noName',s,null,'Bloco 4A Apto 32','other',null);
add('glare',b,'Dora Ensaio','Bloco 12B Apto 23','alpha','p2',{warnings:['glare']});
add('ink',s,'Iara Simulada','BL 4A AP 32','other','p7',{alternate:'BL 4A AP 3',score:0.52});
add('noImage',b,null,null,null,null,{image:false,warnings:['dark']});
add('blank',s,null,null,null,null,{warnings:['blur']});
add('truncated',b,'Iara Simulada','BL 4A AP 23','other','p7');
add('confusable',s,'Dora Ensaio','Bloco 128 apto 23','alpha','p2');
add('zero',b,'Giovana Exemplo','Bloco 7A apto 03','zero','p5');
add('zeroConflict',s,'Giovana Exemplo','Bloco 7A apto 3','zero','p5');
add('sender',b,'Nome Desconhecido','BL 8 AP 41','long',null,{sender:'Marta Lima Borges'});
add('senderOnly',s,null,null,null,null,{sender:'Marta Lima Borges'});
add('legibleConflict',b,'Dora Ensaio','Bloco 4A Apto 32','other',null);
add('conflictBlur',s,'Iara Simulada','BL 8 AP 41','other','p7',{warnings:['glare']});
add('unknown',b,'Nome Desconhecido','BL 90 AP 40',null,null);
add('wrongPrint',s,'Bruna Fictícia','Bloco 5 Apto 23','u15',null);
add('duplicateVolume',b,'Dora Ensaio','12B apto 23','alpha','p2');
add('missingUnit',s,'Iara Simulada','Bloco 4A','other','p7');
add('partialName',b,'Marta','Bloco 8 Apto 41','long','p12');
add('partialError',b,'Marta Lima','Bloco 8 Apto 41','other',null);
add('unknownTruth',s,'Dora Ensaio','Bloco 12B Apto 23',null,null);
add('retry',s,'Pessoa Teste','Bloco 8 Apto 41','long',null,{retry:true});
add('smudge',b,'Nina Simulada','Bloco 128 apto 23','numeric','p13',{score:0.51});
inputs.push({...inputs.find(r=>r.id==='direct'),at:'2026-02-11T12:00:00Z',retry:true});
inputs.push({...inputs[0],id:'excluded',stage:'edited'});
