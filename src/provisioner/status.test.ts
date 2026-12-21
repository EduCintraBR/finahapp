import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { checkProvisionerStatus } from '../server/ops-health';
import { reportStatus } from './status';

it('W3: tolera a pasta ausente e publica o estado no ciclo seguinte, sem expor o caminho', async () => {
  const root = await mkdtemp(join(tmpdir(), 'estado-teste-'));
  const dir = join(root, 'provisioner');
  const file = join(dir, 'provisioner-status.json');
  const log = vi.fn();
  const query = vi.fn().mockResolvedValue([{ waiting: 0, failed: 0 }]);
  const sql = query as unknown as postgres.Sql;
  try {
    await reportStatus(sql, file, 0, log);
    expect(log).toHaveBeenCalledExactlyOnceWith('[provision] status code=Error ENOENT');
    expect((await checkProvisionerStatus(file)).status).toBe('missing');

    await mkdir(dir);
    await reportStatus(sql, file, 1, log);
    expect((await checkProvisionerStatus(file)).status).toBe('failed');
    const previous = await readFile(file, 'utf8');
    expect(JSON.parse(previous)).toEqual({ timestamp: expect.any(Number), full: 1, failed: 0, waiting: 0 });

    query.mockRejectedValueOnce(Object.assign(new Error('detalhe privado'), { code: '55P03' }));
    await reportStatus(sql, file, 0, log);
    expect(log).toHaveBeenLastCalledWith('[provision] status code=Error 55P03');
    expect(await readFile(file, 'utf8')).toBe(previous);

    await reportStatus(sql, file, 0, log);
    expect((await checkProvisionerStatus(file)).status).toBe('ok');
    expect(await readdir(dir)).toEqual(['provisioner-status.json']);
    expect(log).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
