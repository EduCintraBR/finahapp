import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  STOPS,
  TOUR_ANCHORS,
  availableStops,
  mapStop,
  screenFit,
  stepFrom,
  stopButtons,
  stopContent,
  stopCounter,
  type NavForm,
  type StopId,
} from './tour-steps';

const FORMS: NavForm[] = ['bar', 'rail', 'sidebar'];
const all = () => true;

describe('paradas', () => {
  it('5 na barra e no trilho, 6 no menu lateral; as 4 primeiras iguais', () => {
    expect(STOPS.bar).toHaveLength(5);
    expect(STOPS.rail).toHaveLength(5);
    expect(STOPS.sidebar).toHaveLength(6);
    for (const f of FORMS)
      expect(STOPS[f].slice(0, 4)).toEqual(['saldo', 'lancar', 'lancamentos', 'relatorios']);
  });

  it('nenhum texto tem número (Ocultar valores continua valendo)', () => {
    for (const f of FORMS)
      for (const s of STOPS[f]) {
        const { title, lines } = stopContent(s, f);
        expect(`${title} ${lines.join(' ')}`).not.toMatch(/\d/);
      }
  });

  it('textos que mudam com a forma do menu', () => {
    expect(stopContent('lancar', 'bar').title).toBe('Novo lançamento');
    expect(stopContent('lancar', 'rail').title).toBe('Novo lançamento');
    expect(stopContent('lancar', 'sidebar')).toEqual({
      title: 'Lançar',
      lines: ['Aqui você anota um gasto ou uma receita. Atalho: tecla N.'],
    });
    expect(stopContent('mais', 'bar').lines[1]).toMatch(/^Cartões, /);
    expect(stopContent('mais', 'rail').lines[1]).toBe(
      'Orçamentos, Fixos e recorrentes, Empréstimos e Benefícios.',
    );
    expect(stopContent('mais', 'bar').lines).toHaveLength(5);
    expect(stopContent('mais', 'bar').lines.at(-1)).toBe('Em Ajustes você vê este tour de novo.');
  });
});

describe('navegação', () => {
  it('contador sobre as paradas que existem: sem o saldo, a parada 2 vira 1 de 4', () => {
    const av = availableStops('bar', (s) => s !== 'saldo');
    expect(av).toEqual(['lancar', 'lancamentos', 'relatorios', 'mais']);
    expect(stopCounter('lancar', av)).toEqual({ index: 1, total: 4 });
    expect(stopCounter('casa-ajustes', availableStops('sidebar', all))).toEqual({ index: 6, total: 6 });
  });

  it('pula a parada sem alvo, para frente e para trás', () => {
    const av = availableStops('bar', (s) => s !== 'lancamentos');
    expect(stepFrom('lancar', 1, 'bar', av)).toBe('relatorios');
    expect(stepFrom('relatorios', -1, 'bar', av)).toBe('lancar');
    expect(stepFrom('mais', 1, 'bar', av)).toBeNull();
    expect(stepFrom('saldo', -1, 'bar', av)).toBeNull();
  });

  it('a parada atual pode ter sumido: segue da posição dela', () => {
    const av = availableStops('sidebar', (s) => s !== 'relatorios');
    expect(stepFrom('relatorios', 1, 'sidebar', av)).toBe('planejamento-conta');
    expect(stepFrom('relatorios', -1, 'sidebar', av)).toBe('lancamentos');
  });

  it('nenhuma parada: lista vazia (o tour não abre)', () => {
    expect(availableStops('rail', () => false)).toEqual([]);
  });

  it('botões: sem Voltar na primeira; na última, Concluir e sem Pular tour', () => {
    const av = availableStops('bar', all);
    expect(stopButtons('saldo', av)).toEqual({ back: false, skip: true, finish: false });
    expect(stopButtons('lancar', av)).toEqual({ back: true, skip: true, finish: false });
    expect(stopButtons('mais', av)).toEqual({ back: true, skip: false, finish: true });
    const sem = availableStops('bar', (s) => s !== 'saldo');
    expect(stopButtons('lancar', sem).back).toBe(false);
  });

  it('girar ou recolher o menu: a 6 vira a 5; as outras ficam no lugar', () => {
    expect(mapStop('casa-ajustes', 'sidebar', 'rail')).toBe('mais');
    expect(mapStop('planejamento-conta', 'sidebar', 'bar')).toBe('mais');
    expect(mapStop('mais', 'rail', 'sidebar')).toBe('planejamento-conta');
    for (const s of ['saldo', 'lancar', 'lancamentos', 'relatorios'] as StopId[])
      for (const from of FORMS) for (const to of FORMS) expect(mapStop(s, from, to)).toBe(s);
  });
});

describe('marcas no código', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');
  const code = [src('components/layout/app-nav.tsx'), src('components/dashboard/overview.tsx')].join('\n');

  it.each(TOUR_ANCHORS)('a marca data-tour="%s" existe no menu ou no Início', (anchor) => {
    expect(code).toMatch(new RegExp(`["']${anchor}["']`));
  });

  it('as três formas do menu têm a sua marca', () => {
    const nav = src('components/layout/app-nav.tsx');
    for (const f of FORMS) expect(nav).toContain(`data-nav-form="${f}"`);
  });
});

describe('botões em tela baixa para o tamanho do texto', () => {
  it('letra normal: os três botões ficam fixos, também em tela baixa e deitada', () => {
    for (const [w, h] of [
      [375, 812],
      [375, 560],
      [667, 375],
      [820, 1180],
      [1440, 600],
    ] as const)
      expect(screenFit('16px', w, h)).toEqual({ tight: false, row: false });
  });

  it('tamanho de letra com casa decimal conta inteiro', () => {
    // 22 * 25,6 = 563,2: com 25 no lugar de 25,6 daria 550 e esta tela passaria por alta
    expect(screenFit('25.6px', 375, 560).tight).toBe(true);
  });

  it('a 200%: em tela baixa só o principal fica fixo; deitado, ele vai ao lado do texto', () => {
    expect(screenFit('32px', 375, 812)).toEqual({ tight: false, row: false });
    expect(screenFit('32px', 375, 560)).toEqual({ tight: true, row: false });
    expect(screenFit('32px', 320, 568)).toEqual({ tight: true, row: false });
    expect(screenFit('32px', 667, 375)).toEqual({ tight: true, row: true });
    expect(screenFit('32px', 820, 1180)).toEqual({ tight: false, row: false });
  });
});
