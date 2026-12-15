import { readFileSync } from 'node:fs';
import {
  type CasoAcao,
  chamarAcao,
  comparandoBancos,
  falhasDoSucesso,
  formularioCom,
  vestigios,
} from './arnes';
import { type Fixtura, type Mundo, tabelasAlteradas } from './familias';

const OFX = readFileSync('tests/fixtures/nubank-card.ofx');

/** O mesmo arquivo, byte a byte, nas duas Famílias. */
export const enviarFatura: CasoAcao = {
  acao: 'src/app/(app)/importacoes/actions.ts#uploadStatementAction',
  formulario: (f) =>
    formularioCom({ cardId: f.ids.cartaoLivre, file: new File([OFX], `ZZ${f.letra}-fatura.ofx`) }),
  semCampo: { referenceMonth: 'mês da fatura em CSV; não é id' },
  destino: /^\/importacoes\/[0-9a-f-]{36}$/,
  muda: ['audit_log', 'import_batches', 'import_lines', 'invoices'],
};

/**
 * "Arquivo já importado" vale por Família: entra em B, entra em A mesmo depois de B, e a segunda vez em A é recusada.
 * Cada envio muda só o banco de quem enviou.
 */
export async function mesmoArquivoNasDuas(mundo: Mundo): Promise<string[]> {
  const { A, B } = mundo;
  await mundo.recriar('A');
  await mundo.recriar('B');
  const enviar = (f: Fixtura) => chamarAcao(f, B, enviarFatura.acao, enviarFatura.formulario(f));

  const falhas: string[] = [];
  const antes = await mundo.resumo();
  const emB = await enviar(B);
  const depois = await mundo.resumo();
  falhas.push(...falhasDoSucesso(emB, enviarFatura.destino).map((f) => `B primeiro: ${f}`));
  falhas.push(...vestigios(A, emB).map((v) => `B primeiro: marcador de A em ${v}`));
  if (tabelasAlteradas(antes.B, depois.B).join() !== enviarFatura.muda.join()) {
    falhas.push('B primeiro: o envio de B não mudou o banco de B como esperado');
  }
  if (tabelasAlteradas(antes.A, depois.A).length > 0)
    falhas.push('B primeiro: o envio de B mudou o banco de A');

  const emA = await comparandoBancos(mundo, enviarFatura, async () => {
    const resposta = await enviar(A);
    return [...falhasDoSucesso(resposta, enviarFatura.destino), ...vestigios(B, resposta)];
  });
  const deNovo = await comparandoBancos(mundo, {}, async () => {
    const { desfecho } = await enviar(A);
    const texto = JSON.stringify(desfecho);
    return texto.includes('Este arquivo já foi importado.') ? [] : [`devia recusar a repetição: ${texto}`];
  });
  falhas.push(...emA.map((f) => `A depois de B: ${f}`), ...deNovo.map((f) => `A de novo: ${f}`));
  await mundo.recriar('A');
  await mundo.recriar('B');
  return falhas;
}
