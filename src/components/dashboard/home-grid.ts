/**
 * Início (U3, DESIGN.md §6 "Início"). O HTML segue a ordem do celular, que é também a de leitura e do Tab
 * (WCAG 2.4.3): Saldo, Previsto, 4 números e régua → Pendentes (3, com "Paguei", na 1ª tela) → Gastos do mês →
 * Cartões, Orçamentos, Benefícios, Empréstimos → Últimos lançamentos. As colunas nunca vêm de `order-*`:
 * - < 768px: uma coluna, na ordem do HTML;
 * - 768–1023px (iPad retrato), grade: topo na largura toda; Pendentes (com Cartões, Orçamentos…) à esquerda e Gastos
 *   à direita; Últimos lançamentos no fim, na largura toda. `grid-area` = linha inicial / coluna inicial / linha
 *   final / coluna final; a linha que os Gastos atravessam por último é `1fr`, então a sobra fica sob Cartões…;
 * - ≥ 1024px, duas colunas independentes com `float`: topo, Gastos e Últimos à esquerda (`clear-left`), Pendentes e
 *   Cartões… à direita (`clear-right`). Abrir "Ver todos os N pendentes" só cresce a coluna da direita: os Gastos não
 *   se movem (numa grade, a 1ª linha cresceria junto e empurraria os Gastos). Um float não sobe acima de um float
 *   anterior no HTML, então Cartões… começam no máximo na altura dos Gastos.
 */
const MAIN = 'lg:float-left lg:clear-left lg:w-[calc(100%-23.5rem)] xl:w-[calc(100%-25.5rem)]';
const SIDE = 'lg:float-right lg:clear-right lg:w-[22rem] xl:w-[24rem]';

export const HOME_AREA = {
  top: `md:[grid-area:1/1/2/3] ${MAIN}`,
  pending: `md:[grid-area:2/1/3/2] ${SIDE}`,
  spend: `md:[grid-area:2/2/4/3] ${MAIN} lg:mt-8`,
  rest: `md:[grid-area:3/1/4/2] ${SIDE} lg:mt-8`,
  recent: `md:[grid-area:4/1/5/3] ${MAIN} lg:mt-8`,
} as const;

export const HOME_GRID =
  'flex flex-col gap-8 md:grid md:grid-cols-2 md:grid-rows-[auto_auto_1fr_auto] md:items-start md:gap-x-6 lg:flow-root';
