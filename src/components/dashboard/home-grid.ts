/**
 * Início (U3, DESIGN.md §6 "Início"). O HTML segue a ordem do celular, que é também a de leitura e do Tab
 * (WCAG 2.4.3): Saldo, Previsto, 4 números e régua → Pendentes (3, com "Paguei", na 1ª tela) → Gastos do mês →
 * Cartões, Orçamentos, Benefícios, Empréstimos → Últimos lançamentos. As colunas vêm de posições na grade, nunca de
 * `order-*`:
 * - < 768px: uma coluna, na ordem do HTML;
 * - 768–1023px (iPad retrato): topo na largura toda; Pendentes (com Cartões, Orçamentos…) à esquerda e Gastos à
 *   direita; Últimos lançamentos no fim, na largura toda;
 * - ≥ 1024px: coluna principal (topo, Gastos, Últimos lançamentos) e lateral (Pendentes, Cartões, Orçamentos…).
 *   Topo e Pendentes dividem a 1ª linha; Gastos e Cartões… começam juntos logo abaixo do maior dos dois.
 * `grid-area` = linha inicial / coluna inicial / linha final / coluna final.
 */
export const HOME_AREA = {
  top: 'md:[grid-area:1/1/2/3] lg:[grid-area:1/1/2/2]',
  pending: 'md:[grid-area:2/1/3/2] lg:[grid-area:1/2/2/3]',
  spend: 'md:[grid-area:2/2/4/3] lg:[grid-area:2/1/3/2]',
  rest: 'md:[grid-area:3/1/4/2] lg:[grid-area:2/2/4/3]',
  recent: 'md:[grid-area:4/1/5/3] lg:[grid-area:3/1/4/2]',
} as const;
// a última linha que cada coluna atravessa é `1fr`: a sobra fica embaixo do último item, sem abrir vão no meio
export const HOME_GRID =
  'flex flex-col gap-8 md:grid md:grid-cols-2 md:grid-rows-[auto_auto_1fr_auto] md:items-start md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_1fr] xl:grid-cols-[minmax(0,1fr)_24rem]';
