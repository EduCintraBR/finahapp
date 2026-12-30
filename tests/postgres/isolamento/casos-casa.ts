import { type CasoAcao, formularioCom } from './arnes';
import type { Fixtura, Mundo } from './familias';

/** As 22 ações da Casa. */

const casa = (funcao: string) => `src/app/(app)/casa/actions.ts#${funcao}`;
const ID = '[0-9a-f-]{36}';
const novo = (f: Fixtura, area: string) => `ZZ${f.letra}-novo-${area}`;

/** "Usar os sugeridos" só vale com a Casa vazia. */
const esvaziarCasa = ({ comoSuper }: Mundo) =>
  comoSuper('A', async (sql) => {
    await sql`
      TRUNCATE stock_categories, stock_locations, stock_people, stock_products, stock_lots, stock_movements CASCADE
    `;
  });

const criar = (funcao: string, tabela: string, mais: Partial<CasoAcao> = {}): CasoAcao => ({
  acao: casa(funcao),
  formulario: (f) => formularioCom({ name: novo(f, 'nome') }),
  semId: 'só o nome',
  semIdNoEsquema: 'só o nome',
  muda: ['audit_log', tabela],
  ...mais,
});
const mudar = (
  funcao: string,
  tabela: string,
  campos: (f: Fixtura) => Record<string, string>,
  mais: Partial<CasoAcao> = {},
): CasoAcao => ({
  acao: casa(funcao),
  formulario: (f) => formularioCom(campos(f)),
  idsDoEsquema: ['id'],
  muda: ['audit_log', tabela],
  ...mais,
});

const produto = (f: Fixtura) => ({
  name: novo(f, 'produto'),
  categoryId: f.ids.categoriaCasa,
  defaultLocationId: f.ids.local,
  measure: 'UNIT',
  person: [f.ids.morador],
});
const IDS_DO_PRODUTO = ['categoryId', 'defaultLocationId', 'person'];

const DIA = '2026-10-20';

export const ACOES_DA_CASA: CasoAcao[] = [
  criar('createSuggestedStockCategoriesAction', 'stock_categories', {
    formulario: () => formularioCom({}),
    semId: 'a lista é do código',
    preparo: esvaziarCasa,
  }),
  criar('createStockCategoryAction', 'stock_categories', {
    formulario: (f) => formularioCom({ name: novo(f, 'filha'), parentId: f.ids.categoriaCasa }),
    semId: undefined,
    semIdNoEsquema: undefined,
    idsDoEsquema: ['parentId'],
  }),
  mudar('renameStockCategoryAction', 'stock_categories', (f) => ({
    id: f.ids.categoriaCasa,
    name: novo(f, 'nome'),
  })),
  mudar('archiveStockCategoryAction', 'stock_categories', (f) => ({ id: f.ids.categoriaCasaVazia })),
  criar('createStockLocationAction', 'stock_locations'),
  mudar('renameStockLocationAction', 'stock_locations', (f) => ({ id: f.ids.local, name: novo(f, 'nome') })),
  mudar('archiveStockLocationAction', 'stock_locations', (f) => ({ id: f.ids.local })),
  criar('createSuggestedStockPeopleAction', 'stock_people', {
    formulario: () => formularioCom({}),
    semId: 'a lista é do código e das pessoas da própria Família',
    preparo: esvaziarCasa,
  }),
  criar('createStockPersonAction', 'stock_people'),
  mudar('renameStockPersonAction', 'stock_people', (f) => ({ id: f.ids.morador, name: novo(f, 'nome') })),
  mudar('archiveStockPersonAction', 'stock_people', (f) => ({ id: f.ids.morador })),
  {
    acao: casa('createStockProductAction'),
    formulario: (f) => formularioCom(produto(f)),
    idsDoEsquema: IDS_DO_PRODUTO,
    destino: new RegExp(`^/casa/entrada\\?produto=${ID}$`),
    muda: ['audit_log', 'stock_product_people', 'stock_products'],
  },
  {
    acao: casa('updateStockProductAction'),
    formulario: (f) => formularioCom({ ...produto(f), id: f.ids.produtoVazio }),
    idsDoEsquema: ['id', ...IDS_DO_PRODUTO],
    destino: new RegExp(`^/casa/produtos/${ID}$`),
    muda: ['audit_log', 'stock_product_people', 'stock_products'],
  },
  mudar('archiveStockProductAction', 'stock_products', (f) => ({ id: f.ids.produtoVazio }), {
    destino: /^\/casa\/estoque$/,
  }),
  {
    acao: casa('addStockLotAction'),
    formulario: (f) =>
      formularioCom({
        productId: f.ids.produto,
        packages: '3',
        packageName: 'Pacote',
        locationId: f.ids.local,
        entryDate: DIA,
        voltar: 'produto',
      }),
    idsDoEsquema: ['productId', 'locationId'],
    destino: new RegExp(`^/casa/produtos/${ID}$`),
    muda: ['audit_log', 'stock_lots', 'stock_movements'],
  },
  mudar(
    'updateStockLotAction',
    'stock_lots',
    (f) => ({ id: f.ids.lote, packageName: 'Pacote', locationId: f.ids.local, entryDate: '2026-10-12' }),
    { idsDoEsquema: ['id', 'locationId'] },
  ),
  {
    acao: casa('useStockAction'),
    formulario: (f) =>
      formularioCom({
        productId: f.ids.produto,
        kind: 'USE',
        packages: '1',
        lotId: f.ids.lote,
        date: DIA,
      }),
    idsDoEsquema: ['productId', 'lotId'],
    muda: ['audit_log', 'stock_movements'],
  },
  {
    acao: casa('countStockLotAction'),
    formulario: (f) => formularioCom({ lotId: f.ids.lote, counted: '1', date: DIA }),
    idsDoEsquema: ['lotId'],
    muda: ['audit_log', 'stock_movements'],
  },
  mudar('cancelStockMovementAction', 'stock_movements', (f) => ({ id: f.ids.movimento })),
  {
    acao: casa('repackStockAction'),
    formulario: (f) =>
      formularioCom({
        productId: f.ids.produto,
        [`source:${f.ids.lote}`]: '1',
        packages: '1',
        packageName: 'Pote',
        locationId: f.ids.local,
        sealDate: DIA,
      }),
    idsDoEsquema: ['productId', 'locationId'],
    destino: new RegExp(`^/casa/lotes/${ID}$`),
    muda: ['audit_log', 'stock_lots', 'stock_movements'],
  },
  {
    acao: casa('openStockLotAction'),
    formulario: (f) => formularioCom({ lotId: f.ids.caixa, date: DIA }),
    idsDoEsquema: ['lotId'],
    destino: new RegExp(`^/casa/lotes/${ID}$`),
    muda: ['audit_log', 'stock_lots', 'stock_movements'],
  },
  {
    acao: casa('checkStockLotAction'),
    formulario: (f) => formularioCom({ lotId: f.ids.lote, date: DIA }),
    idsDoEsquema: ['lotId'],
    muda: ['audit_log', 'stock_checks'],
  },
];
