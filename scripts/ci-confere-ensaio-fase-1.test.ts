/**
 * Testes do scripts/ci-confere-ensaio-fase-1.sh (EDU-176): a CI só aceita a saída exata do ensaio da fase 1.
 * A saída de verdade do script é conferida em ensaio-fase-1.test.ts ("com empate de created_at").
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const SCRIPT = join(import.meta.dirname, 'ci-confere-ensaio-fase-1.sh');

const CERTA = `passo 0 (travas): pass (projeto=finah-ensaio-f1 app_port=13010 db_port=15433)
código ensaiado: meio=0123456789ab fase1=ba9876543210; a janela só publica este mesmo conteúdo
empate: sim
passo 1 (retrato na fase 0): pass (usuarios=2 tabelas=41)
passo 2 (migracao recusada antes da copia): pass (app e worker nao trocados; volta sem tocar neles)
  3_empate_sem_titular_recusado: pass
passo 3 (copia das contas): pass (conferir=IGUAL contas=2 schema_version=da_imagem)
  4a_copia_fechada: pass
  4b_login_pelo_central_e_totais: pass
  4b_bot_messages_apagada_pela_0013: pass (linhas_antes=0)
  4d_env_app_worker: pass
  4e_central_fora: pass
  4f_bloqueios: pass
  4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)
  4h_volta_automatica_para_edu81: pass
passo 4 (corte para o central): pass tempo_publicacao_fase1_s=31
passo 5 (backup e restauracao): pass (tabelas_central=3 saldos_familia=5 tempo_s=9)
  6a_backup_novo_no_compose_fase0: pass
  6b_imagem_de_backup_da_fase0: pass
passo 6 (volta para a fase 0): pass tempo_volta_s=22
passo 7 (reaplica a fase 1): pass (login, DML, geracao diaria, totais iguais, nginx=ausente)
passo 8 (limpeza): pass (containers=0 volumes=0 redes=0)
RESULTADO: PARCIAL (falta: passo 4g/EDU-87)
`.replace(/^(?=.)/gm, '[ensaio-f1] ');

let T: string;
beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-confere-'));
});
afterAll(() => {
  rmSync(T, { recursive: true, force: true });
});

function conferir(saida: string, code = '3') {
  const log = join(T, 'ensaio.log');
  writeFileSync(log, saida);
  const res = spawnSync('bash', [SCRIPT, code, log], { encoding: 'utf8' });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

/** A saída certa com uma troca; a troca tem que mudar o texto. */
function trocar(de: string | RegExp, para: string) {
  const saida = CERTA.replace(de, () => para);
  expect(saida).not.toBe(CERTA);
  return saida;
}

describe('ci-confere-ensaio-fase-1.sh', () => {
  it('aceita a saída esperada', () => {
    const r = conferir(CERTA);
    expect(r.out).toContain('confere-ensaio: pass (19 linhas conferidas');
    expect(r.code).toBe(0);
  });

  it.each(['0', '1', '2', ''])('recusa a saída certa com código "%s"', (code) => {
    const r = conferir(CERTA, code);
    expect(r.out).toContain(`código de saída ${code} (esperado 3)`);
    expect(r.code).toBe(1);
  });

  const RESULTADO = '[ensaio-f1] RESULTADO: PARCIAL (falta: passo 4g/EDU-87)\n';
  const SEM_4G = '[ensaio-f1]   4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)\n';

  it.each([
    ['FAIL com código 3', RESULTADO, '[ensaio-f1] RESULTADO: FAIL\n', 'linha RESULTADO'],
    ['PARCIAL citando outro item', '4g/EDU-87)\n', '4g/EDU-87, passo 5)\n', 'linha RESULTADO'],
    ['PARCIAL só com outro item', 'passo 4g/EDU-87)\n', 'passo 5)\n', 'linha RESULTADO'],
    ['sem RESULTADO', RESULTADO, '', 'linha RESULTADO'],
    ['RESULTADO repetido', RESULTADO, RESULTADO + RESULTADO, 'linha RESULTADO'],
    ['dois resultados', RESULTADO, `${RESULTADO}[ensaio-f1] RESULTADO: FAIL\n`, 'linha RESULTADO'],
    [
      '4g pendente',
      SEM_4G,
      '[ensaio-f1]   4g_provisioner: PENDENTE (EDU-87)\n',
      'passo 4g não foi conferido',
    ],
    ['sem a linha do 4g', SEM_4G, '', 'passo 4g não foi conferido'],
    ['outra pendência', 'empate: sim', 'passo 9: PENDENTE', 'falha, trava ou pendência'],
    ['linha FALHA', 'empate: sim', 'FALHA: algo', 'falha, trava ou pendência'],
    ['linha TRAVA', 'empate: sim', 'TRAVA: algo', 'falha, trava ou pendência'],
    ['linha fail', 'empate: sim', 'passo 9: fail', 'falha, trava ou pendência'],
    ['erro inesperado', 'empate: sim', 'erro inesperado na linha 3', 'falha, trava ou pendência'],
    ['pass a mais', 'empate: sim', 'passo 9: pass', '20 linhas pass (esperado 19)'],
    ['nenhum usuário', 'usuarios=2', 'usuarios=0', 'linha pass nº 2 não é a esperada'],
    ['nenhum saldo conferido', 'saldos_familia=5', 'saldos_familia=0', 'linha pass nº 14 não é a esperada'],
    ['tabela apagada sem a contagem', ' (linhas_antes=0)', '', 'linha pass nº 8 não é a esperada'],
    ['texto a mais no fim', 'schema_version=da_imagem)', 'schema_version=da_imagem) x', 'linha pass nº 5'],
  ])('recusa: %s', (_, de, para, motivo) => {
    const r = conferir(trocar(de, para));
    expect(r.out).toContain(motivo);
    expect(r.out).not.toContain('confere-ensaio: pass');
    expect(r.code).toBe(1);
  });

  const passes = CERTA.split('\n').filter((l) => /\bpass\b/.test(l));

  it('recusa quando falta, repete ou sai de ordem qualquer linha pass', () => {
    expect(passes).toHaveLength(19);
    passes.forEach((linha, i) => {
      expect(conferir(trocar(`${linha}\n`, '')).code, `sem: ${linha}`).toBe(1);
      const outra = passes[(i + 1) % passes.length]!;
      expect(conferir(trocar(linha, outra)).code, `trocada: ${linha}`).toBe(1);
    });
  });

  it('recusa saída vazia e uso errado', () => {
    expect(conferir('').code).toBe(1);
    expect(spawnSync('bash', [SCRIPT, '3', join(T, 'nao-existe')]).status).toBe(2);
    expect(spawnSync('bash', [SCRIPT, '3']).status).toBe(2);
  });
});
