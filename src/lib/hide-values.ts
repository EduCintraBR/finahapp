/**
 * "Ocultar valores": o olho do cabeçalho troca todo valor em dinheiro por uma máscara fixa. Protege de quem olha a tela;
 * não é controle de acesso e não muda nenhuma conta. A escolha fica no aparelho, num cookie que o servidor lê para já
 * mandar o primeiro HTML mascarado. O cookie só existe com os valores ocultos e não guarda nenhum dado da pessoa.
 * Este arquivo serve ao proxy, ao servidor e ao navegador: nada aqui importa React.
 */
export const HIDE_VALUES_COOKIE = 'finah-hide-values';
export const HIDE_VALUES_CHANNEL = 'finah-hide-values';
/** Máscara sem "R$", para número que já vai sem ele (rótulo curto de gráfico). */
export const MASK_DIGITS = '••••';
/** Máscara única para zero, negativo e bilhão: a largura não entrega o valor. O espaço é sem quebra. */
export const MASK = `R$ ${MASK_DIGITS}`;
/** O que o leitor de tela ouve no lugar da máscara. */
export const MASK_LABEL = 'valor oculto';

const ONE_YEAR = 31_536_000;

const serialize = (hidden: boolean, https: boolean) =>
  `${HIDE_VALUES_COOKIE}=${hidden ? '1' : ''}; Path=/; Max-Age=${hidden ? ONE_YEAR : 0}; SameSite=Lax${https ? '; Secure' : ''}`;

/** Lê o cabeçalho `Cookie` ou o `document.cookie`. Na dúvida (valor estranho, cookie repetido), oculta. */
export function readHideValues(cookies: string | null | undefined): boolean {
  return (cookies ?? '').split(';').some((c) => c.split('=', 1)[0]!.trim() === HIDE_VALUES_COOKIE);
}

/**
 * O Safari guarda por no máximo 7 dias o cookie gravado pela página. Por isso o proxy o grava de novo por 1 ano, só
 * quando o navegador carrega uma página (`Sec-Fetch-Dest: document`): num pedido de dados já em andamento, a resposta
 * desfaria um "Mostrar valores" recém-clicado. Sem o cabeçalho não dá para saber, então não grava.
 */
export function renewHideValues(request: Request, response: Response, https: boolean): Response {
  if (request.headers.get('sec-fetch-dest') === 'document' && readHideValues(request.headers.get('cookie')))
    response.headers.append('set-cookie', serialize(true, https));
  return response;
}

// ---- navegador ----

/** Quem quer saber quando a escolha muda (nesta aba ou em outra). */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Canal com as outras abas, aberto enquanto alguém acompanha. Um só por aba: quem envia não recebe a própria mensagem. */
let channel: BroadcastChannel | null = null;

/** O navegador recusou o cookie: os valores ficam ocultos só até recarregar. Só o navegador escreve aqui. */
let hiddenInMemory = false;

const readCookie = () => {
  try {
    return readHideValues(document.cookie);
  } catch {
    return false; // cookies bloqueados
  }
};

/** Estado atual no navegador. */
export const hideValuesSnapshot = () => hiddenInMemory || readCookie();

/** Grava a escolha e avisa esta aba e as outras. Devolve `false` se o navegador não guardou o cookie. */
export function setHideValues(hidden: boolean): boolean {
  try {
    document.cookie = serialize(hidden, window.location.protocol === 'https:');
  } catch {
    // cookies bloqueados: a leitura abaixo percebe
  }
  const saved = readCookie() === hidden;
  hiddenInMemory = hidden && !saved;
  notify();
  channel?.postMessage(hidden);
  return saved;
}

/** Acompanha a escolha: nesta aba, nas outras (canal) e na volta à tela ("Voltar" do navegador, troca de aba ou app). */
export function subscribeHideValues(cb: () => void): () => void {
  listeners.add(cb);
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(HIDE_VALUES_CHANNEL);
    channel.onmessage = (e: MessageEvent<unknown>) => {
      hiddenInMemory = e.data === true && !readCookie();
      notify();
    };
  }
  window.addEventListener('pageshow', cb);
  document.addEventListener('visibilitychange', cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      channel?.close();
      channel = null;
    }
    window.removeEventListener('pageshow', cb);
    document.removeEventListener('visibilitychange', cb);
  };
}

// ---- texto ----

/**
 * "R$ 1.234,56", "-R$ 5,00", "− R$ 5,00" e "R$ 1,2 mil", com espaço comum ou sem quebra (`\s` cobre os dois). O hífen
 * só é sinal colado no "R$" e sem algarismo antes: em "Aluguel - R$ 300,00" e "R$ 1,00-R$ 2,00" ele é pontuação.
 */
const MONEY =
  /(?:[+−]\s?|(?<!\d)-)?R\$\s?[-−]?\d+(?:[.,]\d+)*(?:\s(?:mil|mi|bi|tri|milh(?:ão|ões)|bilh(?:ão|ões)|trilh(?:ão|ões))(?!\p{L}))?/gu;

/**
 * Troca pela máscara cada valor com "R$" de um texto pronto (erro do servidor, aviso). Datas, porcentagens e quantidades
 * ficam. O mínimo fixo das parcelas ("ter pelo menos R$ 0,01") é regra do app, não valor da pessoa, e também fica.
 */
export function maskMoneyText(text: string): string {
  return text.replace(MONEY, (found, at: number) =>
    /^R\$\s?0,01$/.test(found) && /(?:ter|receber) pelo menos\s$/.test(text.slice(0, at)) ? found : MASK,
  );
}
