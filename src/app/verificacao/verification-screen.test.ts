import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RecoveryScreen } from './recovery-screen';
import { VerificationScreen } from './verification-screen';

vi.mock('@/app/sair/actions', () => ({ signOutAction: vi.fn() }));

const enrollment = {
  prazo: '20/12/2026 às 15:10',
  qr: 'data:image/png;base64,',
  chave: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  pending: false,
  onConfirm: vi.fn(),
};
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('Verificação em duas etapas', () => {
  it.each([undefined, 'mesma', 'nova'] as const)('prazo e retomada (%s)', (retomada) => {
    const html = render(h(VerificationScreen, { ...enrollment, retomada }));
    const copy = text(html);
    expect(copy).toContain(`Termine até ${enrollment.prazo}.`);
    expect(copy).toContain(`O prazo continua valendo até ${enrollment.prazo}.`);
    expect(copy.includes('Falta só ligar')).toBe(!!retomada);
    expect(copy.includes('apague a entrada antiga')).toBe(retomada === 'nova');
    expect(copy).toContain(enrollment.chave);
    expect(html).not.toContain('href="/sair"');
    expect(html).toMatch(/<form[^>]*><button[^>]*type="submit"[^>]*>Sair/);
    expect(html).not.toContain('recovery-codes');
  });

  it('permite colar com espaços e não manda o código na URL antes da hidratação', () => {
    const html = render(h(VerificationScreen, enrollment));
    const input = html.match(/<input[^>]*>/)?.[0].toLowerCase();
    expect(input).toContain('inputmode="numeric"');
    expect(input).toContain('autocomplete="one-time-code"');
    expect(input).toContain('maxlength="10"');
    expect(input).not.toMatch(/placeholder=|name=/);
    expect(input).toContain('readonly');
    expect(html).toMatch(/<button[^>]* disabled=[^>]*>Confirmar código/);
  });

  it.each([
    ['codigo-invalido', 'Código inválido.'],
    ['muitas-tentativas', 'Muitas tentativas.'],
    ['conexao', 'Não foi possível confirmar agora.'],
  ] as const)('mantém QR e chave após %s', (error, message) => {
    const html = render(h(VerificationScreen, { ...enrollment, error }));
    expect(html).toContain('role="alert"');
    expect(html).toContain(message);
    expect(html).toContain('alt="QR code para o aplicativo autenticador"');
    expect(text(html)).toContain(enrollment.chave);
  });

  it.each([
    ['etapa-expirada', 'Esta etapa venceu por tempo.', '/login', '/convite'],
    [
      'cadastro-vencido',
      'Este cadastro venceu. Peça um convite novo a quem enviou o link.',
      '/convite',
      '/login',
    ],
  ] as const)('%s substitui o formulário e oferece só a saída correta', (reason, message, href, other) => {
    const html = render(h(VerificationScreen, { reason }));
    expect(html).toContain(message);
    expect(html).not.toContain('apagado');
    expect(html).toContain(`href="${href}"`);
    expect(html).not.toContain(`href="${other}"`);
    expect(html).not.toMatch(/<form|<input|<img|totp-secret|recovery-codes/);
  });

  it('bloqueia o envio enquanto confirma', () => {
    const html = render(h(VerificationScreen, { ...enrollment, pending: true }));
    expect(html).toMatch(/<button[^>]* disabled=[^>]*>Confirmando…/);
  });
});

describe('Guardar códigos', () => {
  const codes = Array.from({ length: 10 }, (_, i) => `abcd-efg${i}`);
  it.each([undefined, 'pending'] as const)('os dez códigos permanecem visíveis (envio: %s)', (status) => {
    const html = render(h(RecoveryScreen, { codes, status, onContinue: vi.fn() }));
    for (const code of codes) expect(html.split(code)).toHaveLength(2);
    expect(html).toContain('Copiar códigos');
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*required/);
    expect(html).not.toMatch(/totp-secret|Termine até|Sair|href="\/sair"|Ajustes/);
    expect(html).toContain('Verificação ativada');
    expect(html).toContain(
      'Se você fechar esta tela antes de guardar, ao entrar de novo você poderá gerar códigos novos. Os de agora deixarão de valer.',
    );
    expect(html).toContain(status ? 'Verificando…' : 'Continuar');
  });

  it('códigos gerados de novo avisam que os anteriores não valem mais', () => {
    const html = render(h(RecoveryScreen, { codes, fresh: true, onContinue: vi.fn() }));
    expect(html).toContain('Códigos novos gerados');
    expect(html).toContain('Guarde os seus novos códigos de recuperação');
    expect(html).toContain('Eles aparecem só agora, e os anteriores não valem mais.');
    expect(html).not.toMatch(/Verificação ativada|Sair|href="\/sair"/);
  });

  it.each([
    ['failed', 'Não foi possível confirmar agora. Confira a internet e tente de novo.', null],
    [{ limitado: 15 }, 'Muitas tentativas. Tente de novo em instantes.', /aria-disabled="true"/],
    [{ limitado: 300 }, 'Muitas tentativas. Tente de novo em instantes.', /aria-disabled="true"/],
  ] as const)('o Guardei que não chegou ao servidor mantém os códigos (%j)', (status, text, locked) => {
    const html = render(h(RecoveryScreen, { codes, status, onContinue: vi.fn() }));
    for (const code of codes) expect(html.split(code)).toHaveLength(2);
    expect(html).toContain(text);
    const button = html.match(/<button[^>]*>Continuar/)?.[0] ?? '';
    if (locked) expect(button).toMatch(locked);
    else expect(button).not.toMatch(/ (aria-)?disabled=/);
  });
});

describe('Aviso de limite antes do formulário', () => {
  it('não apresenta chave ou campo se a consulta inicial atingiu o limite', () => {
    const html = render(h(VerificationScreen, { reason: 'muitas-tentativas' }));
    expect(html).toContain('Muitas tentativas. Aguarde alguns minutos e tente de novo.');
    expect(html).toContain('Sair e continuar depois');
    expect(html).not.toMatch(/<input|<img|totp-secret|recovery-codes/);
  });
});

describe('Tela 2 com o prazo (EDU-202)', () => {
  // Dados fictícios.
  const codes = Array.from({ length: 10 }, (_, i) => `abcd-efg${i}`);

  it.each([false, true])(
    'mostra o prazo logo acima da nota de fechar a tela (códigos novos: %s)',
    (fresh) => {
      const html = render(
        h(RecoveryScreen, { codes, fresh, prazo: '25/12/2026 às 10:00', onContinue: vi.fn() }),
      );
      expect(html).toMatch(
        /<p class="text-sm leading-relaxed">Guarde os códigos até 25\/12\/2026 às 10:00\. Depois desse prazo, você precisará de um convite novo\.<\/p><p class="[^"]*">Se você fechar esta tela/,
      );
      // Classe exata acima: sem vermelho. Sem alerta e sem contagem.
      expect(html).not.toMatch(/role="alert"|restam|horas/);
    },
  );

  it('sem prazo, a frase não aparece', () => {
    expect(render(h(RecoveryScreen, { codes, onContinue: vi.fn() }))).not.toContain('Guarde os códigos até');
  });
});
