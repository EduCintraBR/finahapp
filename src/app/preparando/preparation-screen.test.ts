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

  it('cadastro vencido (EDU-202) pede convite novo e não oferece códigos nem nova tentativa', () => {
    const html = render({ situacao: 'cadastro-vencido' });
    expect(html).toContain('Este cadastro venceu');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Peça um convite novo a quem enviou o link.');
    expect(html).toContain('href="/convite"');
    expect(html).not.toMatch(/Tentar de novo|Guardei|avisado/);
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

  it('no limite de pedidos, avisa e trava o botão sem tirar o foco até o fim da espera', () => {
    const html = render({ situacao: 'falhou', onRetry: vi.fn(), retry: { limitado: 15 } });
    expect(html).toContain('Muitas tentativas. Tente de novo em instantes.');
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Tentar de novo/);
    expect(html).toMatch(/<div id="([^"]+)">.*aria-describedby="\1"/s);
    expect(html).not.toMatch(/<button[^>]* disabled=[^>]*>Tentar de novo/);
  });

  it('no fim da espera, avisa o leitor de tela e devolve o botão', () => {
    const html = render({ situacao: 'falhou', onRetry: vi.fn(), retry: 'released' });
    expect(html).toMatch(/<p role="status" class="sr-only">Você já pode tentar de novo.<\/p>/);
    expect(html).not.toMatch(/aria-disabled=|Muitas tentativas/);
  });
});

describe('Códigos de recuperação não confirmados', () => {
  const pending = { situacao: 'codigos-pendentes', onGenerate: vi.fn() } as const;

  it('explica que os códigos antigos deixam de valer e oferece novos códigos', () => {
    const html = render(pending);
    expect(html).toContain('Verificação ativada');
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Falta guardar os seus códigos de recuperação<\/h2>/);
    expect(html).toContain(
      'Os códigos criados antes não aparecem de novo. Para continuar, gere códigos novos.',
    );
    expect(html).toContain('Os códigos antigos deixam de valer. Se você guardou algum, pode apagar.');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Gerar novos códigos/);
    expect(html).not.toMatch(/Tentar de novo|recovery-codes|role="alert"/);
    expect(html).toMatch(/<form[^>]*><button[^>]*type="submit"[^>]*>Sair/);
  });

  it('com os códigos trocados em outra aba, avisa acima do botão, que segue ativo', () => {
    const html = render({ ...pending, replaced: true });
    expect(html).toMatch(
      /role="alert"[^>]*>Foram gerados códigos novos em outra tela, e os que estavam aqui deixaram de valer.<\/p>.*Gerar novos códigos/s,
    );
    const button = html.match(/<button[^>]*>Gerar novos códigos/)?.[0] ?? '';
    expect(button).not.toMatch(/ (aria-)?disabled=/);
    expect(render(pending)).not.toContain('Foram gerados códigos novos');
  });

  it.each([
    ['pending', 'Gerando…', / disabled=/],
    ['failed', 'Não foi possível gerar os códigos agora. Confira a internet e tente de novo.', null],
    [{ limitado: 60 }, 'Muitas tentativas. Tente de novo em instantes.', /aria-disabled="true"/],
    [
      { limitado: 420 },
      'Você pediu códigos novos várias vezes em pouco tempo. Tente de novo em cerca de 7 minutos.',
      /aria-disabled="true"/,
    ],
  ] as const)('pedido %j', (generate, text, locked) => {
    const html = render({ ...pending, generate });
    expect(html).toContain(text);
    const button = html.match(/<button[^>]*>(?:Gerando…|Gerar novos códigos)/)?.[0] ?? '';
    if (locked) expect(button).toMatch(locked);
    else expect(button).not.toMatch(/ (aria-)?disabled=/);
  });
});

describe('Prazo para guardar os códigos (EDU-202)', () => {
  const pending = { situacao: 'codigos-pendentes', onGenerate: vi.fn() } as const;
  const text =
    'Guarde os códigos até 25/12/2026 às 10:00. Depois desse prazo, você precisará de um convite novo.';

  it('mostra o prazo abaixo da explicação, em texto normal, sem alerta nem contagem', () => {
    const html = render({ ...pending, prazo: '25/12/2026 às 10:00' });
    expect(html).toMatch(
      /Para continuar, gere códigos novos\.<\/p><p class="mt-2 text-sm leading-relaxed">Guarde os códigos até 25\/12\/2026 às 10:00\. Depois desse prazo, você precisará de um convite novo\.<\/p>/,
    );
    // Classe exata acima: sem vermelho. Sem alerta e sem contagem.
    expect(html).not.toMatch(/role="alert"|restam|horas/);
  });

  it('sem prazo, a frase não aparece', () => {
    expect(render(pending)).not.toContain('Guarde os códigos até');
    expect(render({ situacao: 'cadastro-vencido' })).not.toContain(text);
  });
});
