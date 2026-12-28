/**
 * Comando de convite de titular (EDU-253), rodado pelo responsável no serviço `provisioner`:
 *
 *   node dist/convite.mjs criar <https://endereço-do-app>
 *   node dist/convite.mjs listar
 *   node dist/convite.mjs revogar <id>
 *
 * Sai com 0 (feito), 1 (recusa ou falha) ou 64 (uso errado). O link só aparece no `criar`, uma vez. Nenhuma mensagem
 * repete o que foi digitado: pode ser um link de convite colado por engano.
 */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { centralDatabaseUrl, MIGRATION_LOCK_TIMEOUT_MS } from '../db/central-setup';
import { ROLES } from '../db/roles';
import { errorCode } from '../server/error-code';
import type { TitularInviteState } from '../server/titular-invites';
import {
  createTitularInvite,
  listTitularInvites,
  revokeTitularInvite,
  TITULAR_INVITE_HOURS,
} from './invites';
import { MAX_HOUSEHOLDS } from './requests';

const USAGE = `[convite] uso:
  criar <https://endereço-do-app>   cria um convite e mostra o link uma única vez
  listar                            mostra os convites e as vagas
  revogar <id>                      cancela um convite que ainda não foi usado`;

const STATE_LABEL: Record<TitularInviteState['state'], string> = {
  open: 'aberto',
  expired: 'vencido',
  revoked: 'revogado',
  awaiting_mfa: 'usado: falta ligar o 2FA',
  awaiting_household: 'usado: Família em preparo',
  with_household: 'usado: Família criada',
  used: 'usado: conta ou Família não existe mais',
  signup_deleted: 'usado: cadastro apagado por prazo',
};

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

/** Só a origem, em HTTPS. Endereço com caminho, usuário, consulta ou `#` é recusado. */
export function appOrigin(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && (value === url.origin || value === `${url.origin}/`)
    ? url.origin
    : null;
}

type Command = { name: 'criar'; origin: string } | { name: 'listar' } | { name: 'revogar'; id: string };

export function parseCommand(args: readonly string[]): Command | null {
  const [name, value, ...rest] = args;
  if (rest.length > 0) return null;
  if (name === 'listar') return value === undefined ? { name } : null;
  if (value === undefined) return null;
  if (name === 'criar') {
    const origin = appOrigin(value);
    return origin ? { name, origin } : null;
  }
  if (name === 'revogar' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    return { name, id: value.toLowerCase() };
  }
  return null;
}

function connect(): postgres.Sql {
  return postgres(centralDatabaseUrl(process.env.CENTRAL_DATABASE_URL ?? ''), {
    max: 1,
    onnotice: () => {},
    connection: { lock_timeout: MIGRATION_LOCK_TIMEOUT_MS },
  });
}

async function execute(command: Command, sql: postgres.Sql, out: (line: string) => void): Promise<number> {
  if (command.name === 'criar') {
    const invite = await createTitularInvite(sql);
    if (!invite) {
      out(`[convite] recusado: as ${MAX_HOUSEHOLDS} vagas estão ocupadas. Nenhum convite foi criado.`);
      return 1;
    }
    out(
      `Convite criado. Serve uma vez e vale ${TITULAR_INVITE_HOURS} horas, até ${dateTime.format(invite.expiresAt)}.`,
    );
    out(`Vagas ocupadas: ${invite.occupied} de ${MAX_HOUSEHOLDS}.`);
    out(`Para cancelar: revogar ${invite.id}`);
    out('Link (não aparece de novo; mande só para a pessoa convidada):');
    out(`${command.origin}/convite#${invite.token}`);
    return 0;
  }

  if (command.name === 'listar') {
    const { invites, occupied } = await listTitularInvites(sql);
    out(`Vagas ocupadas: ${occupied} de ${MAX_HOUSEHOLDS}.`);
    if (invites.length === 0) out('Nenhum convite de titular.');
    for (const i of invites) {
      out(
        `${i.id}  criado ${dateTime.format(i.createdAt)}  vence ${dateTime.format(i.expiresAt)}  ${STATE_LABEL[i.state]}`,
      );
    }
    return 0;
  }

  const result = await revokeTitularInvite(sql, command.id);
  if (result.revoked) {
    out('Convite revogado. O link não funciona mais e a vaga ficou livre.');
    return 0;
  }
  out(
    result.state === 'not_found'
      ? '[convite] não encontrei esse convite. Use listar para ver os ids.'
      : `[convite] nada mudou. Situação do convite: ${STATE_LABEL[result.state]}.`,
  );
  return 1;
}

export async function runInviteCli(
  args: readonly string[],
  { open = connect, out = console.log, err = console.error } = {},
): Promise<number> {
  const command = parseCommand(args);
  if (!command) {
    err(USAGE);
    return 64;
  }
  let sql: postgres.Sql | undefined;
  try {
    sql = open();
    const [role] = await sql`SELECT current_user AS name, current_setting('is_superuser') AS elevated`;
    if (role?.name !== ROLES.provisioner || role.elevated !== 'off') throw new Error('Papel inválido.');
    return await execute(command, sql, out);
  } catch (error) {
    err(
      `[convite] ${command.name} falhou code=${errorCode(error)}. Use listar para conferir antes de repetir.`,
    );
    return 1;
  } finally {
    await sql?.end({ timeout: 5 });
  }
}

// Mesmo cuidado do central-setup.ts: só roda como entrada, nunca empacotado dentro de outro script.
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])convite\.(ts|mjs)$/.test(entry);
if (isMain) {
  process.exitCode = await runInviteCli(process.argv.slice(2));
}
