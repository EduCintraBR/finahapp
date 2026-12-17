import { describe, expect, it } from 'vitest';
import { centralDatabaseUrl, isCentralStep, runCentralStep } from './central-setup';

describe('central-setup', () => {
  it('troca só o nome do banco na URL', () => {
    expect(centralDatabaseUrl('postgres://finah_provisioner:segredo@db:5432/finah')).toBe(
      'postgres://finah_provisioner:segredo@db:5432/finah_central',
    );
    expect(centralDatabaseUrl('postgres://u:p@h:5432/finah?sslmode=disable', 'finah_central_test')).toBe(
      'postgres://u:p@h:5432/finah_central_test?sslmode=disable',
    );
  });

  it('recusa nome de banco inválido ou do próprio Postgres', () => {
    for (const name of ['postgres', 'template1', 'template0', 'Finah', 'a-b', '']) {
      expect(() => centralDatabaseUrl('postgres://u:p@h:5432/finah', name)).toThrow(
        'Nome de banco inválido.',
      );
    }
  });

  it('aceita só os 3 passos do deploy', () => {
    expect(['prepare', 'migrate', 'grants'].every(isCentralStep)).toBe(true);
    for (const step of [undefined, '', 'all', 'PREPARE']) {
      expect(isCentralStep(step)).toBe(false);
    }
  });

  it('recusa parâmetro não aceito na URL antes de conectar', async () => {
    // Porta 1: se tentasse conectar, o erro seria o da conexão.
    await expect(runCentralStep('prepare', 'postgres://u@127.0.0.1:1/finah?dbname=outro')).rejects.toThrow(
      'Parâmetro de conexão não permitido na URL do banco.',
    );
  });
});
