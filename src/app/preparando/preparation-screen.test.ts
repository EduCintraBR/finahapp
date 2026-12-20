import { createElement as h, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PreparationScreen } from './preparation-screen';

vi.mock('@/app/sair/actions', () => ({ signOutAction: vi.fn() }));

function render(state: ComponentProps<typeof PreparationScreen>['state'], offline = false) {
  return renderToStaticMarkup(h(PreparationScreen, { state, offline }));
}

describe('Preparo da Família', () => {
  it('não antecipa o preparo antes da resposta ou durante a entrada', () => {
    for (const html of [render(null), render({ situacao: 'pronta' })]) {
      expect(html).not.toMatch(/<h2|<button|Preparando|role="alert"/);
    }
  });

  it.each([
    ['preparando', 'Preparando sua Família'],
    ['demorando', 'Está demorando mais que o normal'],
  ] as const)('%s só informa, sem sugerir nova tentativa', (situacao, title) => {
    const html = render({ situacao });
    expect(html).toContain(title);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('href="/sair"');
    expect(html).toMatch(/<form[^>]*><button[^>]*type="submit"[^>]*>Sair/);
    expect(html).not.toMatch(/Tentar de novo|role="alert"|aria-valuenow/);
  });

  it.each([
    [1, 'cerca de 1 minuto para'],
    [2, 'cerca de 2 minutos para'],
    [10, 'cerca de 10 minutos para'],
    [undefined, 'Aguarde 10 minutos para'],
  ] as const)('espera de %s minuto(s)', (minutos, message) => {
    const html = render({ situacao: 'aguarde', minutos });
    expect(html).toContain(message);
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(/avisado|aguarde o retorno/i);
    expect(html).not.toContain('Tentar de novo');
  });

  it('limite diário não oferece nova tentativa', () => {
    const html = render({ situacao: 'limite-do-dia' });
    expect(html).toContain('limite de 3 tentativas por hoje');
    expect(html).toContain('Tente de novo amanhã.');
    expect(html).not.toMatch(/avisado|aguarde o retorno/i);
    expect(html).not.toContain('Tentar de novo');
  });

  it('falta de conexão não vira falha no preparo', () => {
    for (const html of [render(null, true), render({ situacao: 'demorando' }, true)]) {
      expect(html).toContain('Sem conexão no momento. Tentando reconectar…');
      expect(html).not.toMatch(/Tentar de novo|role="alert"|já foi avisado/);
    }
  });

  it('oferece uma tentativa, bloqueia durante o envio e permite repetir em caso de erro', () => {
    const failure = { situacao: 'falhou', onRetry: vi.fn() } as const;
    const html = render(failure);
    expect(html).not.toMatch(/avisado|aguarde o retorno/i);
    expect(html).toContain('Não deu para preparar sua Família agora.');
    expect(html).toContain('Tentar de novo');
    expect(render({ ...failure, retry: 'pending' })).toMatch(/<button[^>]* disabled=[^>]*>Tentando…/);
    const failed = render({ ...failure, retry: 'failed' });
    expect(failed).toContain('Não foi possível enviar o pedido agora.');
    expect(failed).toContain('Tentar de novo');
    expect(failed).not.toContain(' disabled=');
  });
});
