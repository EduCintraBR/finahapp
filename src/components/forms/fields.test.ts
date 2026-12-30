import { createElement as h, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Field } from './fields';

const render = (props: Omit<ComponentProps<typeof Field>, 'label' | 'htmlFor'>) =>
  renderToStaticMarkup(h(Field, { label: 'Nome', htmlFor: 'nome', ...props }));

describe('Field', () => {
  it('com o campo direto, nada muda: sem id na mensagem e sem aria no campo', () => {
    const html = render({ error: 'Informe o seu nome.', children: h('input', { id: 'nome' }) });
    expect(html).toContain('<input id="nome"/>');
    expect(html).toContain('<p role="alert"');
    expect(html).not.toContain('nome-message');
  });

  it('com função, liga o erro ao campo', () => {
    const html = render({
      error: 'Informe o seu nome.',
      hint: 'Como a Família vê você.',
      children: (aria) => h('input', { id: 'nome', ...aria }),
    });
    expect(html).toContain('<input id="nome" aria-invalid="true" aria-describedby="nome-message"/>');
    expect(html).toMatch(/<p id="nome-message" role="alert"[^>]*>Informe o seu nome\.</);
    expect(html).not.toContain('Como a Família');
  });

  it('com quietError, o erro continua ligado ao campo, sem ser um segundo alerta', () => {
    const html = render({
      error: 'Convite recusado.',
      quietError: true,
      children: (aria) => h('input', { id: 'nome', ...aria }),
    });
    expect(html).toContain('<input id="nome" aria-invalid="true" aria-describedby="nome-message"/>');
    expect(html).not.toContain('role="alert"');
  });

  it('com função, liga a dica sem marcar erro; sem mensagem, não aponta para nada', () => {
    const children = (aria: object) => h('input', { id: 'nome', ...aria });
    const hint = render({ hint: 'Como a Família vê você.', children });
    expect(hint).toContain('<input id="nome" aria-describedby="nome-message"/>');
    expect(hint).toMatch(/<p id="nome-message" class/);
    expect(render({ children })).toContain('<input id="nome"/>');
  });
});
