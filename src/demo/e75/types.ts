export type Role = 'admin' | 'porteiro' | 'morador';
export type SimHandler = (args: any) => any;
/** view: amostra da área para o papel atual (alterar no lugar persiste na aba); views: todos os papéis. */
export type AreaSim = (action: string, data: any, ctx: { id: string; role: Role; view: any; views: Record<string, any> }) => any;
/** Leitura simulada, quando a tela depende do que a pessoa fez na aba (lote, encomenda). Dispensa a amostra; confere o papel. */
export type AreaView = (args: any) => any;
