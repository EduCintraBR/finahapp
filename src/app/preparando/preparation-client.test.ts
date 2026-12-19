import { afterEach, describe, expect, it, vi } from 'vitest';
import { pollDelay, requestPreparation } from './preparation-client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Consulta e troca por sessão', () => {
  it.each(['preparando', 'demorando', 'falhou', 'pronta', 'limite-do-dia'] as const)(
    'consulta %s sem gravar',
    async (situacao) => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ situacao }));
      vi.stubGlobal('fetch', fetch);
      expect(await requestPreparation()).toEqual({ situacao });
      const [url, options] = fetch.mock.calls[0]!;
      expect(url).toBe('/api/preparo');
      expect(options).toMatchObject({ mode: 'same-origin', cache: 'no-store' });
      expect(options.method).toBeUndefined();
      expect(options.body).toBeUndefined();
    },
  );

  it.each(['entrar', 'tentar'] as const)('envia só a ação %s no POST', async (acao) => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ situacao: 'preparando' }));
    vi.stubGlobal('fetch', fetch);
    await requestPreparation(acao);
    expect(fetch).toHaveBeenCalledWith(
      '/api/preparo',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao }),
        cache: 'no-store',
        mode: 'same-origin',
      }),
    );
  });

  it('trata 401 sem tentar ler o corpo', async () => {
    const response = new Response(null, { status: 401 });
    const json = vi.spyOn(response, 'json');
    vi.stubGlobal('fetch', async () => response);
    expect(await requestPreparation('entrar')).toBe('unauthorized');
    expect(json).not.toHaveBeenCalled();
  });

  it('distingue falta de rede, falha do servidor e resposta desconhecida de falha na criação', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error())
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(Response.json({ situacao: 'outra' })),
    );
    expect(await requestPreparation()).toBe('offline');
    expect(await requestPreparation('tentar')).toBe('offline');
    expect(await requestPreparation()).toBe('unknown');
  });

  it('aceita os minutos inteiros entre 1 e 10 e ignora dados inesperados', async () => {
    for (const minutos of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1.5, '2', null]) {
      const data = { situacao: 'aguarde', minutos };
      vi.stubGlobal('fetch', async () => Response.json(data));
      expect(await requestPreparation()).toEqual(
        typeof minutos === 'number' && Number.isInteger(minutos) && minutos >= 1 && minutos <= 10
          ? data
          : 'unknown',
      );
    }
  });

  it('consulta de 2,5 em 2,5 segundos ou de 15 em 15 quando a pessoa precisa aguardar', () => {
    expect(pollDelay(null)).toBe(2500);
    for (const situacao of ['preparando', 'demorando'] as const) expect(pollDelay({ situacao })).toBe(2500);
    for (const situacao of ['falhou', 'limite-do-dia'] as const) expect(pollDelay({ situacao })).toBe(15000);
    expect(pollDelay({ situacao: 'aguarde', minutos: 1 })).toBe(15000);
  });
});
