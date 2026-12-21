import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearVerificationTicketAction } from './actions';

const { readTicket, setTicket, verificationData } = vi.hoisted(() => ({
  readTicket: vi.fn(),
  setTicket: vi.fn(),
  verificationData: vi.fn(),
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/db/central-client', () => ({ getCentralDb: () => ({}) }));
vi.mock('@/server/auth/authenticate', () => ({ clientIp: () => '203.0.113.7' }));
vi.mock('@/server/auth/limiter', () => ({ loginLimiter: () => ({}) }));
vi.mock('@/server/auth/secret-box', () => ({ appKeys: () => ({ key: 'chave-ficticia' }) }));
vi.mock('@/server/auth/signup-cookies', () => ({ readTicket, setTicket }));
vi.mock('@/server/auth/signup-verification', () => ({ verificationData, confirmSignup: vi.fn() }));

describe('B2: apagar o tíquete vencido ao abrir', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readTicket.mockResolvedValue('tiquete-ficticio');
  });

  it.each(['ok', 'muitas-tentativas'])(
    'verificação %s não apaga o tíquete (outra aba pode estar nela)',
    async (situacao) => {
      verificationData.mockResolvedValue({ situacao });
      await clearVerificationTicketAction();
      expect(readTicket).toHaveBeenCalledExactlyOnceWith('verify');
      expect(verificationData).toHaveBeenCalledOnce();
      expect(setTicket).not.toHaveBeenCalled();
    },
  );

  it.each(['cadastro-vencido', 'etapa-expirada'])(
    'verificação %s apaga só o tíquete de verificação',
    async (situacao) => {
      verificationData.mockResolvedValue({ situacao });
      await expect(clearVerificationTicketAction()).resolves.toBeUndefined();
      expect(setTicket).toHaveBeenCalledExactlyOnceWith('verify');
    },
  );

  it('sem tíquete, limpa sem consultar a conta', async () => {
    readTicket.mockResolvedValue(null);
    await clearVerificationTicketAction();
    expect(verificationData).not.toHaveBeenCalled();
    expect(setTicket).toHaveBeenCalledExactlyOnceWith('verify');
  });
});
