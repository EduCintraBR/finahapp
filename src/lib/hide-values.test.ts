import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compactBRL } from '@/components/charts/compact';
import { formatBRL } from '@/domain/money';
import {
  hideValuesSnapshot,
  MASK,
  maskMoneyText,
  readHideValues,
  renewHideValues,
  setHideValues,
  subscribeHideValues,
} from './hide-values';

describe('readHideValues', () => {
  it('oculta com o cookie; sem ele ou com nome parecido, mostra', () => {
    expect(readHideValues('finah-hide-values=1')).toBe(true);
    expect(readHideValues('a=b; finah-hide-values=1; c=d')).toBe(true);
    for (const none of [
      null,
      undefined,
      '',
      'a=b',
      'xfinah-hide-values=1',
      'finah-hide-values-2=1',
      'a=finah-hide-values=1',
    ])
      expect(readHideValues(none), String(none)).toBe(false);
  });

  it('na dúvida (repetido ou com valor estranho), oculta', () => {
    expect(readHideValues('finah-hide-values=0; finah-hide-values=1')).toBe(true);
    expect(readHideValues('finah-hide-values=sim')).toBe(true);
    expect(readHideValues('finah-hide-values=')).toBe(true);
  });
});

describe('renewHideValues', () => {
  const run = (dest: string | null, cookie: string, https = false) => {
    const headers = new Headers({ cookie });
    if (dest) headers.set('sec-fetch-dest', dest);
    const res = new Response(null, { headers: { 'set-cookie': 'outro=1' } });
    return renewHideValues(new Request('http://localhost/', { headers }), res, https).headers.getSetCookie();
  };

  it('na carga de página, grava de novo por 1 ano e mantém os outros cookies; o valor recebido não volta', () => {
    const renewed = 'finah-hide-values=1; Path=/; Max-Age=31536000; SameSite=Lax';
    expect(run('document', 'finah-hide-values=1')).toEqual(['outro=1', renewed]);
    expect(run('document', 'finah-hide-values=xyz')).toEqual(['outro=1', renewed]);
    expect(run('document', 'finah-hide-values=1', true)).toEqual(['outro=1', `${renewed}; Secure`]);
  });

  it('não grava em pedido de dados, sem o cabeçalho nem com os valores visíveis', () => {
    expect(run('empty', 'finah-hide-values=1')).toEqual(['outro=1']);
    expect(run(null, 'finah-hide-values=1')).toEqual(['outro=1']);
    expect(run('document', 'a=b')).toEqual(['outro=1']);
  });
});

describe('a escolha no navegador', () => {
  let written: string[];
  let blocked: boolean;
  let stop: () => void;
  const changed = vi.fn();
  let page: EventTarget;

  beforeEach(() => {
    written = [];
    blocked = false;
    changed.mockClear();
    page = new EventTarget();
    let jar = '';
    vi.stubGlobal(
      'document',
      Object.defineProperty(new EventTarget(), 'cookie', {
        get: () => jar,
        set: (c: string) => {
          written.push(c);
          if (!blocked) jar = c.includes('Max-Age=0') ? '' : c.split(';')[0]!;
        },
      }),
    );
    vi.stubGlobal('window', Object.assign(page, { location: { protocol: 'https:' } }));
    stop = subscribeHideValues(changed);
  });
  afterEach(() => {
    setHideValues(false);
    stop();
    vi.unstubAllGlobals();
  });

  it('grava ao ocultar e apaga com os mesmos atributos ao mostrar', () => {
    expect(setHideValues(true)).toBe(true);
    expect(hideValuesSnapshot()).toBe(true);
    expect(setHideValues(false)).toBe(true);
    expect(hideValuesSnapshot()).toBe(false);
    expect(written).toEqual([
      'finah-hide-values=1; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
      'finah-hide-values=; Path=/; Max-Age=0; SameSite=Lax; Secure',
    ]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('com o cookie recusado, oculta assim mesmo, avisa que não guardou e não volta a mostrar sozinho', () => {
    blocked = true;
    expect(setHideValues(true)).toBe(false);
    page.dispatchEvent(new Event('pageshow'));
    expect(hideValuesSnapshot()).toBe(true);
    setHideValues(false);
    expect(hideValuesSnapshot()).toBe(false);
  });

  it('confere de novo na volta à página e à aba', () => {
    page.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('segue a troca feita em outra aba, mesmo quando o navegador não guarda o cookie', async () => {
    const other = new BroadcastChannel('finah-hide-values');
    other.postMessage(true);
    await vi.waitFor(() => expect(hideValuesSnapshot()).toBe(true));
    other.postMessage(false);
    await vi.waitFor(() => expect(hideValuesSnapshot()).toBe(false));
    expect(changed).toHaveBeenCalledTimes(2);
    other.close();
  });
});

describe('maskMoneyText', () => {
  it('troca qualquer valor pela mesma máscara', () => {
    for (const cents of [0, 1, 1234, -500, 123456789, 99999999999])
      expect(maskMoneyText(formatBRL(cents)), formatBRL(cents)).toBe(MASK);
    for (const text of [
      'R$ 1.234,56',
      'R$1.234,56',
      '-R$ 5,00',
      '−R$ 5,00',
      '− R$ 5,00',
      '+ R$ 5,00',
      'R$ -5,00',
      'R$ 890',
      'R$ 1234.56',
    ])
      expect(maskMoneyText(text), text).toBe(MASK);
  });

  it('cobre o formato curto com "R$", com espaço comum ou sem quebra', () => {
    for (const cents of [89000, 460000, 230000000, 450000000000])
      expect(maskMoneyText(`R$ ${compactBRL(cents)}`), compactBRL(cents)).toBe(MASK);
    for (const unit of ['mil', 'mi', 'bi', 'tri', 'milhão', 'milhões', 'bilhões'])
      expect(maskMoneyText(`R$ 1,2 ${unit}.`)).toBe(`${MASK}.`);
    expect(maskMoneyText('R$ 2 milhas')).toBe(`${MASK} milhas`);
  });

  it('vários valores na frase: só eles mudam', () => {
    expect(
      maskMoneyText('Saldo insuficiente: faltam R$ 1.234,56, de R$ 2.000,00. Tente até 28/11/2026.'),
    ).toBe(`Saldo insuficiente: faltam ${MASK}, de ${MASK}. Tente até 28/11/2026.`);
    expect(maskMoneyText('Aluguel - R$ 300,00')).toBe(`Aluguel - ${MASK}`);
    expect(maskMoneyText('De R$ 1,00-R$ 2,00')).toBe(`De ${MASK}-${MASK}`);
  });

  it('datas, porcentagens, quantidades e o mínimo fixo da parcela ficam', () => {
    for (const text of [
      'Vence em 28/11/2026, 3 de 12, 45,5%, 1,5 kg e 2 mil pontos.',
      'Cada parcela precisa ter pelo menos R$ 0,01.',
      'Cada parcela precisa receber pelo menos R$ 0,01.',
      'Digite o valor em R$.',
    ])
      expect(maskMoneyText(text)).toBe(text);
    expect(maskMoneyText('Faltam R$ 0,01.')).toBe(`Faltam ${MASK}.`);
    expect(maskMoneyText('O aporte precisa cobrir pelo menos R$ 0,01.')).toBe(
      `O aporte precisa cobrir pelo menos ${MASK}.`,
    );
    expect(maskMoneyText('Pague pelo menos R$ 0,015 ou R$ 10,00')).not.toMatch(/\d/);
  });
});
