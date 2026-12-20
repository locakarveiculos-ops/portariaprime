// Bateria de regressão separada, posterior ao corte. Nenhuma referência é passada ao decisor.
export const extra = [
  ['pessoa explícita', 'individual','João Sintético','Apto 11 Bloco 2','hom2','p9'],
  ['homônimo sem endereço', 'lote','João Sintético',null,'hom1','p8'],
  ['inversão ambígua','lote','Eva Ensaio','12B 23','alpha','p3'],
  ['nome de outro bloco','lote','Carla Modelo','Bloco 5 apartamento 23','u15','p1'],
  ['endereço com zero','individual','Helen Modelo','Bloco 7A AP 3','plain','p6'],
  ['outro morador','individual','Eva Ensaio','BL 12B AP 23','alpha','p3'],
  ['documento em vez de unidade','lote','Dora Ensaio','Pedido 12345678','alpha','p2'],
  ['sobrenome faltando','individual','Marta Lima','BL 8 AP 41','other',null],
  ['nome sem acento','lote','Fabio Espelho','BL 23 AP 12B','mirror','p4'],
  ['sem correspondência','individual','Pessoa Desconhecida','BL 12B AP 23','other',null],
  ['mesmo nome na mesma casa','individual','Olga Demo','AP 14 TORRE 6B','two',null],
  ['reserva sem imagem','lote',null,null,null,null],
].map(([scenario,flow,name,address,unit,person],i)=>({scenario,reference:unit?{unit,person}:null,
  input:{id:`extra${i}`,tenant:'a',flow,stage:'paddle_original',at:'2026-03-01T12:00:00Z',image:!!name,retry:false,
    read:{regions:['DESTINATÁRIO',name,address].filter(Boolean).map((text,j)=>({text,score:0.99,box:[0.05,0.1*j,0.95,0.1*j+0.06]})),barcodes:[],quality:{warnings:name?[]:['blur']}}}}));
