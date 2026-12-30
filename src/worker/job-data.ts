/**
 * Conteúdo dos jobs do pg-boss (EDU-85, H1/C5). A fila fica no banco central, que tem backup próprio: o job leva só
 * ids (`householdId` e outros `...Id`, em formato UUID), nunca valor, nome, descrição ou nome de banco.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_KEY_RE = /^[a-z][a-zA-Z]{0,40}Id$/;

export type JobData = Readonly<Record<string, string>> | null;

/** Confere o conteúdo antes de enfileirar ou agendar. Lança se houver qualquer campo que não seja id. */
export function jobData(data: JobData): JobData {
  if (data === null) return null;
  if (typeof data !== 'object' || Array.isArray(data) || Object.getPrototypeOf(data) !== Object.prototype) {
    throw new Error('Conteúdo de job recusado: só ids.');
  }
  for (const [key, value] of Object.entries(data)) {
    if (!ID_KEY_RE.test(key) || typeof value !== 'string' || !UUID_RE.test(value)) {
      throw new Error('Conteúdo de job recusado: só ids.');
    }
  }
  return data;
}
