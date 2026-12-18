/**
 * Tour guiado (EDU-163): a lista única de paradas, os textos (UX-EDU-160) e a navegação entre elas.
 * Sem DOM aqui: quem diz se um alvo está visível é o componente (`guided-tour.tsx`).
 *
 * O menu tem três formas (barra < 768px, trilho 768–1279px ou menu recolhido, menu lateral ≥ 1280px) e cada parada
 * aponta para o item real da forma que está na tela, pela marca `data-tour`.
 */

export type NavForm = 'bar' | 'rail' | 'sidebar';

export type StopId =
  'saldo' | 'lancar' | 'lancamentos' | 'relatorios' | 'mais' | 'planejamento-conta' | 'casa-ajustes';

/** As marcas `data-tour` que o tour procura. `saldo-topo` é o destaque menor da parada 1 em tela baixa. */
export const TOUR_ANCHORS = [
  'saldo',
  'saldo-topo',
  'lancar',
  'lancamentos',
  'relatorios',
  'mais',
  'planejamento-conta',
  'casa-ajustes',
] as const;
export type TourAnchor = (typeof TOUR_ANCHORS)[number];

/** As paradas de cada forma, na ordem. Barra e trilho: 5; menu lateral: 6. */
export const STOPS: Record<NavForm, readonly StopId[]> = {
  bar: ['saldo', 'lancar', 'lancamentos', 'relatorios', 'mais'],
  rail: ['saldo', 'lancar', 'lancamentos', 'relatorios', 'mais'],
  sidebar: ['saldo', 'lancar', 'lancamentos', 'relatorios', 'planejamento-conta', 'casa-ajustes'],
};

export type StopContent = { title: string; lines: string[] };

const MORE_TAIL = [
  'Importar extrato, Conferir saldo e Categorias.',
  'Casa, com o estoque da despensa, e Ajustes.',
  'Em Ajustes você vê este tour de novo.',
];

/** Textos finais da UX (UX-EDU-160, 17/12). Sem número: "Ocultar valores" continua valendo. */
export function stopContent(stop: StopId, form: NavForm): StopContent {
  switch (stop) {
    case 'saldo':
      return {
        title: 'Saldo e mês',
        lines: [
          'Aqui ficam o saldo da conta e o resumo do mês. Para ver outro mês, use as setas lá em cima.',
        ],
      };
    case 'lancar':
      return form === 'sidebar'
        ? { title: 'Lançar', lines: ['Aqui você anota um gasto ou uma receita. Atalho: tecla N.'] }
        : { title: 'Novo lançamento', lines: ['Aqui você anota um gasto ou uma receita.'] };
    case 'lancamentos':
      return { title: 'Lançamentos', lines: ['Aqui ficam todos os gastos e receitas do mês, um por um.'] };
    case 'relatorios':
      return {
        title: 'Relatórios',
        lines: ['Aqui você vê para onde o dinheiro foi: por categoria e mês a mês.'],
      };
    case 'mais':
      return {
        title: 'Mais',
        lines: [
          'Em Mais ficam:',
          // o trilho já tem Cartões
          form === 'rail'
            ? 'Orçamentos, Fixos e recorrentes, Empréstimos e Benefícios.'
            : 'Cartões, Orçamentos, Fixos e recorrentes, Empréstimos e Benefícios.',
          ...MORE_TAIL,
        ],
      };
    case 'planejamento-conta':
      return {
        title: 'Planejamento e Conta',
        lines: [
          'Em Planejamento ficam Orçamentos, Fixos e recorrentes, Empréstimos e Benefícios.',
          'Em Conta, Importar extrato, Conferir saldo e Categorias.',
        ],
      };
    case 'casa-ajustes':
      return {
        title: 'Casa e Ajustes',
        lines: [
          'Casa é outra área do app, com o estoque da despensa, água, limpeza e remédios. Em Ajustes ficam a sua senha, o tema e a conta, e você vê este tour de novo.',
        ],
      };
  }
}

/** As paradas que existem agora: só as que têm alvo visível na forma atual. */
export function availableStops(form: NavForm, isVisible: (stop: StopId) => boolean): StopId[] {
  return STOPS[form].filter(isVisible);
}

/** Contador `x de N` sobre as paradas que existem (sem o saldo, a parada 2 vira `1 de 4`). */
export function stopCounter(stop: StopId, available: readonly StopId[]): { index: number; total: number } {
  return { index: available.indexOf(stop) + 1, total: available.length };
}

/**
 * A parada seguinte (`+1`) ou anterior (`-1`) que existe, a partir da posição de `from` na lista completa da forma.
 * `null` quando não há mais nenhuma naquela direção. A parada atual pode ter sumido: conta a posição dela, não a dela
 * na lista das que existem.
 */
export function stepFrom(
  from: StopId,
  dir: 1 | -1,
  form: NavForm,
  available: readonly StopId[],
): StopId | null {
  const all = STOPS[form];
  for (let i = all.indexOf(from) + dir; i >= 0 && i < all.length; i += dir) {
    if (available.includes(all[i]!)) return all[i]!;
  }
  return null;
}

/**
 * Girar o aparelho ou recolher o menu no meio do tour: segue na mesma posição; a parada 6 do menu lateral vira a 5
 * (`Mais`) na barra e no trilho, e a 5 de lá vira `Planejamento e Conta`.
 */
export function mapStop(stop: StopId, from: NavForm, to: NavForm): StopId {
  const i = STOPS[from].indexOf(stop);
  const list = STOPS[to];
  return list[Math.min(Math.max(i, 0), list.length - 1)]!;
}

/** Botões de cada parada: sem `Voltar` na primeira; na última, `Concluir` no lugar de `Próximo` e sem `Pular tour`. */
export function stopButtons(stop: StopId, available: readonly StopId[]) {
  const i = available.indexOf(stop);
  const last = i === available.length - 1;
  return { back: i > 0, skip: !last, finish: last };
}

export type ScreenFit = { tight: boolean; row: boolean };

/**
 * Tela baixa e estreita para o tamanho do texto (medidas em rem; ex.: 375x560 a 200%): os três botões, um por linha,
 * tomariam o lugar do texto. `tight`: só o principal fica fixo; `Pular tour` e `Voltar` rolam depois do texto.
 * `row`: celular deitado com texto grande (667x375 a 200%), sem altura nem para isso: o principal vai ao lado do texto.
 */
export function screenFit(fontSize: string, width: number, height: number): ScreenFit {
  const rem = Number(fontSize.replace('px', ''));
  const tight = height < 22 * rem && width < 30 * rem;
  return { tight, row: tight && height < 15 * rem && width >= 18 * rem };
}
