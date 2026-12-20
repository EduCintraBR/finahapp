import { expect, it, vi } from 'vitest';
import { provisionHouseholdDatabase } from './provision-household';

const driver = vi.hoisted(() => vi.fn());
vi.mock('postgres', () => ({ default: driver }));

it('limita a espera por trava no central a 5 s antes da reserva, sem limitar a consulta', async () => {
  const release = vi.fn();
  const end = vi.fn();
  driver.mockReturnValueOnce({
    reserve: async () => ({ unsafe: async () => [{ locked: false }], release }),
    end,
  });

  await expect(
    provisionHouseholdDatabase('postgres://example.invalid/base', {
      dbName: 'hh_teste',
      centralDb: 'central_teste',
      lockTimeoutMs: 250, // Ajuste exclusivo da conexão da Família.
    }),
  ).rejects.toMatchObject({ step: 'connect', code: 'LOCK_BUSY' });

  expect(driver).toHaveBeenCalledExactlyOnceWith(
    'postgres://example.invalid/central_teste',
    expect.objectContaining({ max: 1, connection: { lock_timeout: 5_000 } }),
  );
  expect(release).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledOnce();
});
