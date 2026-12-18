/**
 * Versão do esquema de cada Família (EDU-86, Famílias F1-7).
 *
 * A versão é a `tag` da última migração de `drizzle/meta/_journal.json` (ex.: `0012_tirar_bot_do_schema`). O
 * `migrate` grava em `households.schema_version` a versão que acabou de aplicar em cada Família. O app compara a
 * versão da Família com a que a imagem dele espera: se for diferente, aquela Família fica "Em manutenção", em vez
 * de rodar consultas num esquema errado. As outras seguem normais.
 *
 * Aqui só a regra de comparação (EDU-86a). A tela "Em manutenção" e a ligação com o resolvedor da Família são da
 * EDU-86b, depois da EDU-84.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import journal from '../../drizzle/meta/_journal.json';

interface Journal {
  entries: readonly { tag: string }[];
}

export function schemaVersionOf(j: Journal): string {
  const last = j.entries.at(-1);
  if (!last) throw new Error('Pasta de migrações sem nenhuma migração.');
  return last.tag;
}

/** Versão de uma pasta de migrações (a que o `migrate` aplica de fato). */
export function readSchemaVersion(migrationsFolder: string): string {
  return schemaVersionOf(
    JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as Journal,
  );
}

/** Versão que esta imagem do app espera em toda Família. */
export const EXPECTED_SCHEMA_VERSION = schemaVersionOf(journal);

/** Versão nula (Família nunca migrada por este `migrate`) também é manutenção. */
export function householdNeedsMaintenance(
  household: { schemaVersion: string | null },
  expected: string = EXPECTED_SCHEMA_VERSION,
): boolean {
  return household.schemaVersion !== expected;
}
