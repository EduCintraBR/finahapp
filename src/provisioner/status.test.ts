import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { checkProvisionerStatus } from '../server/ops-health';
import { clearStatus, reportStatus } from './status';

it('W3: tolera a pasta ausente e publica o estado no ciclo seguinte, sem expor o caminho', async () => {
  const root = await mkdtemp(join(tmpdir(), 'estado-teste-'));
  const dir = join(root, 'provisioner');
  const file = join(dir, 'provisioner-status.json');
  const log = vi.fn();
  const query = vi.fn().mockResolvedValue([{ waiting: 0, failed: 0, unsaved: 0 }]);
  const sql = query as unknown as postgres.Sql;
  try {
    await reportStatus(sql, file, 0, log);
    expect(log).toHaveBeenCalledExactlyOnceWith('[provision] status code=Error ENOENT');
    expect((await checkProvisionerStatus(file)).status).toBe('missing');

    await mkdir(dir);
    await reportStatus(sql, file, 1, log);
    expect((await checkProvisionerStatus(file)).status).toBe('failed');
    const previous = await readFile(file, 'utf8');
    expect(JSON.parse(previous)).toEqual({
      timestamp: expect.any(Number),
      full: 1,
      failed: 0,
      waiting: 0,
      unsaved: 0,
    });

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

it('apaga o estado velho ao subir: nada de "ok" até o 1º estado desta versão, sem seguir link simbólico', async () => {
  const root = await mkdtemp(join(tmpdir(), 'estado-teste-'));
  const dir = join(root, 'provisioner');
  const file = join(dir, 'provisioner-status.json');
  const outro = join(root, 'outro.json');
  const query = vi.fn().mockResolvedValue([{ waiting: 0, failed: 0, unsaved: 0 }]);
  const sql = query as unknown as postgres.Sql;
  try {
    await clearStatus(file); // pasta ausente: não é erro
    await mkdir(dir);
    await clearStatus(file); // arquivo ausente: não é erro

    // Arquivo do contêiner anterior, recente o bastante para o healthcheck (idade < 60 s).
    await writeFile(
      file,
      JSON.stringify({ timestamp: Math.floor(Date.now() / 1000), full: 0, failed: 0, waiting: 0 }),
    );
    expect((await checkProvisionerStatus(file)).status).toBe('ok');
    await clearStatus(file);
    expect(await readdir(dir)).toEqual([]);
    expect((await checkProvisionerStatus(file)).status).toBe('missing');

    await reportStatus(sql, file, 0, vi.fn());
    expect((await checkProvisionerStatus(file)).status).toBe('ok');

    // Link simbólico no lugar do arquivo: some o link, o destino fica intacto.
    await writeFile(outro, 'intacto');
    await rm(file);
    await symlink(outro, file);
    await clearStatus(file);
    expect(await readdir(dir)).toEqual([]);
    expect(await readFile(outro, 'utf8')).toBe('intacto');

    // Falha que não é "ausente" (aqui, caminho sob um arquivo) lança: falha alto, nunca segue com o arquivo velho.
    await expect(clearStatus(join(outro, 'provisioner-status.json'))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('EDU-202: a contagem de "Guardei" pendente vai no estado como número e não muda o resultado', async () => {
  const root = await mkdtemp(join(tmpdir(), 'estado-teste-'));
  const file = join(root, 'provisioner-status.json');
  const query = vi.fn().mockResolvedValue([{ waiting: 0, failed: 0, unsaved: 3 }]);
  try {
    await reportStatus(query as unknown as postgres.Sql, file, 0, vi.fn());
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      timestamp: expect.any(Number),
      full: 0,
      failed: 0,
      waiting: 0,
      unsaved: 3,
    });
    expect((await checkProvisionerStatus(file)).status).toBe('ok');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
