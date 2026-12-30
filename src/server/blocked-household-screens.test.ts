/**
 * EDU-85 (P3 da revisão do #235): com a Família `blocked`, as telas e as ações não chegam ao banco da Família.
 * O caminho é o real (página → getServiceCtx → validSession → getHouseholdDb); só a sessão, o central e o driver
 * são falsos. Nenhuma conexão é aberta e nenhuma consulta ou serviço da Família roda.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import type { ValidSession } from '@/server/auth/session-check';

const spies = vi.hoisted(() => ({
  driver: vi.fn(),
  listLoans: vi.fn(),
  deleteLoan: vi.fn(),
  session: null as ValidSession | null,
}));

vi.mock('postgres', () => ({ default: spies.driver }));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('next/cache', () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: spies.session?.id }, sessionVersion: 1 }) }));
vi.mock('@/db/central-client', async (orig) => ({
  ...(await orig<typeof import('@/db/central-client')>()),
  getCentralDb: () => ({}),
}));
vi.mock('@/server/auth/session-check', async (orig) => ({
  ...(await orig<typeof import('@/server/auth/session-check')>()),
  validSession: async () => spies.session,
}));
vi.mock('@/db/queries/loans', async (orig) => ({
  ...(await orig<typeof import('@/db/queries/loans')>()),
  listLoans: spies.listLoans,
}));
vi.mock('@/server/loans', async (orig) => ({
  ...(await orig<typeof import('@/server/loans')>()),
  deleteLoan: spies.deleteLoan,
}));

function blockedSession(status: ValidSession['householdStatus']): ValidSession {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'Teste',
    email: 'bloqueada@exemplo.test',
    householdId: '00000000-0000-4000-8000-0000000000b2',
    dbName: 'hh_bloqueada_teste',
    householdStatus: status,
    schemaVersion: EXPECTED_SCHEMA_VERSION,
  };
}

beforeEach(() => {
  process.env.DATABASE_URL = 'postgres://db/finah';
  spies.driver.mockReset();
  spies.listLoans.mockReset();
  spies.deleteLoan.mockReset();
});

describe('Família fora de active nas telas (EDU-85, P3 do #235)', () => {
  it.each(['blocked', 'provisioning', 'deleting'] as const)(
    'página de empréstimos com Família %s: recusa genérica, sem conexão nem consulta',
    async (status) => {
      spies.session = blockedSession(status);
      const { default: LoansPage } = await import('@/app/(app)/emprestimos/page');
      await expect(LoansPage()).rejects.toMatchObject({
        name: 'HouseholdUnavailableError',
        message: 'Família indisponível.',
      });
      expect(spies.driver).not.toHaveBeenCalled();
      expect(spies.listLoans).not.toHaveBeenCalled();
    },
    20000,
  );

  it('ação com Família blocked: devolve erro genérico ao cliente e não roda o serviço', async () => {
    spies.session = blockedSession('blocked');
    const { deleteLoanAction } = await import('@/app/(app)/emprestimos/actions');
    const fd = new FormData();
    fd.set('id', '00000000-0000-4000-8000-0000000000b3');
    await expect(deleteLoanAction(null, fd)).resolves.toEqual({ ok: false, error: 'Família indisponível.' });
    expect(spies.driver).not.toHaveBeenCalled();
    expect(spies.deleteLoan).not.toHaveBeenCalled();
  });

  it('controle: com a Família active a mesma página chega ao banco (o teste não passa por acaso)', async () => {
    spies.session = blockedSession('active');
    spies.driver.mockImplementation(() => {
      throw new Error('driver falso');
    });
    const { default: LoansPage } = await import('@/app/(app)/emprestimos/page');
    await expect(LoansPage()).rejects.toBeTruthy();
    expect(spies.driver).toHaveBeenCalledTimes(1);
    expect(spies.listLoans).not.toHaveBeenCalled();
  });
});
