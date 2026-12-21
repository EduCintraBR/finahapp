/**
 * Testes do scripts/ci-confere-ensaio-fase-1.sh (EDU-176 / EDU-89): a CI só aceita a saída exata do ensaio da fase 1
 * com saída 0, RESULTADO: PASS e passo 4g funcional (nunca mais PARCIAL/código 3).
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
  4g_provisioner: pass (ativacao, isolamento, recusa, repeticao, limpeza)
  4h_backup_novo_na_1a: pass
  4h_volta_automatica_para_edu81: pass
passo 4 (corte para o central): pass tempo_publicacao_fase1_s=31
passo 5 (backup e restauracao): pass (tabelas_central=3 saldos_familia=5 tempo_s=9)
  6a_backup_novo_no_compose_fase0: pass
  6b_imagem_de_backup_da_fase0: pass
passo 6 (volta para a fase 0): pass tempo_volta_s=22
passo 7 (reaplica a fase 1): pass (login, DML, geracao diaria, totais iguais, nginx=ausente)
passo 8 (limpeza): pass (containers=0 volumes=0 redes=0)
RESULTADO: PASS
`.replace(/^(?=.)/gm, '[ensaio-f1] ');

let T: string;
beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-confere-'));
});
afterAll(() => {
  rmSync(T, { recursive: true, force: true });
});

function conferir(saida: string, code = '0') {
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
  it('aceita a saída esperada com código 0 e passo 4g', () => {
    const r = conferir(CERTA);
    expect(r.out).toContain('confere-ensaio: pass (21 linhas conferidas; passo 4g incluído)');
    expect(r.code).toBe(0);
  });

  it('aceita o passo 3 com o banco à frente da imagem do meio (schema_version nula)', () => {
    const r = conferir(trocar('schema_version=da_imagem)', 'schema_version=nula_banco_a_frente)'));
    expect(r.out).toContain('confere-ensaio: pass (21 linhas conferidas');
    expect(r.code).toBe(0);
  });

  it.each(['1', '2', '3', ''])('recusa a saída certa com código "%s" (PARCIAL legado não vale)', (code) => {
    const r = conferir(CERTA, code);
    expect(r.out).toContain(`código de saída ${code} (esperado 0)`);
    expect(r.code).toBe(1);
  });

  const RESULTADO = '[ensaio-f1] RESULTADO: PASS\n';
  const PASS_4G = '[ensaio-f1]   4g_provisioner: pass (ativacao, isolamento, recusa, repeticao, limpeza)\n';

  it.each([
    ['FAIL com código 0', RESULTADO, '[ensaio-f1] RESULTADO: FAIL\n', 'linha RESULTADO'],
    [
      'PARCIAL do lote 4 com código 0',
      RESULTADO,
      '[ensaio-f1] RESULTADO: PARCIAL (falta: passo 4g/EDU-87)\n',
      'linha RESULTADO',
    ],
    ['sem RESULTADO', RESULTADO, '', 'linha RESULTADO'],
    ['RESULTADO repetido', RESULTADO, RESULTADO + RESULTADO, 'linha RESULTADO'],
    ['dois resultados', RESULTADO, `${RESULTADO}[ensaio-f1] RESULTADO: FAIL\n`, 'linha RESULTADO'],
    [
      '4g não se aplica (dispensa antiga do lote 4)',
      PASS_4G,
      '[ensaio-f1]   4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)\n',
      'falha, trava, pendência ou parcial',
    ],
    [
      '4g pendente',
      PASS_4G,
      '[ensaio-f1]   4g_provisioner: PENDENTE (EDU-87)\n',
      'falha, trava, pendência ou parcial',
    ],
    ['4g incompleto (sem limpeza)', ', limpeza)', ')', 'linha pass nº 12 não é a esperada'],
    ['sem a linha do 4g', PASS_4G, '', '20 linhas pass (esperado 21)'],
    ['outra pendência', 'empate: sim', 'passo 9: PENDENTE', 'falha, trava, pendência ou parcial'],
    ['linha PARCIAL solta', 'empate: sim', 'PARCIAL', 'falha, trava, pendência ou parcial'],
    ['linha FALHA', 'empate: sim', 'FALHA: algo', 'falha, trava, pendência ou parcial'],
    ['linha TRAVA', 'empate: sim', 'TRAVA: algo', 'falha, trava, pendência ou parcial'],
    ['linha fail', 'empate: sim', 'passo 9: fail', 'falha, trava, pendência ou parcial'],
    ['erro inesperado', 'empate: sim', 'erro inesperado na linha 3', 'falha, trava, pendência ou parcial'],
    ['pass a mais', 'empate: sim', 'passo 9: pass', '22 linhas pass (esperado 21)'],
    ['nenhum usuário', 'usuarios=2', 'usuarios=0', 'linha pass nº 2 não é a esperada'],
    ['nenhum saldo conferido', 'saldos_familia=5', 'saldos_familia=0', 'linha pass nº 16 não é a esperada'],
    ['tabela apagada sem a contagem', ' (linhas_antes=0)', '', 'linha pass nº 8 não é a esperada'],
    ['texto a mais no fim', 'schema_version=da_imagem)', 'schema_version=da_imagem) x', 'linha pass nº 5'],
    ['schema_version de outro jeito', 'schema_version=da_imagem)', 'schema_version=nula)', 'linha pass nº 5'],
    [
      'banco à frente com texto a mais',
      'schema_version=da_imagem)',
      'schema_version=nula_banco_a_frente) x',
      'linha pass nº 5',
    ],
  ])('recusa: %s', (_, de, para, motivo) => {
    const r = conferir(trocar(de, para));
    expect(r.out).toContain(motivo);
    expect(r.out).not.toContain('confere-ensaio: pass');
    expect(r.code).toBe(1);
  });

  it('recusa saída PARCIAL completa do lote 4 com código 3', () => {
    const parcialLote4 = CERTA.replace(
      PASS_4G,
      '[ensaio-f1]   4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)\n',
    )
      .replace('[ensaio-f1]   4h_backup_novo_na_1a: pass\n', '')
      .replace(RESULTADO, '[ensaio-f1] RESULTADO: PARCIAL (falta: passo 4g/EDU-87)\n');
    const r = conferir(parcialLote4, '3');
    expect(r.code).toBe(1);
    expect(r.out).toContain('código de saída 3 (esperado 0)');
  });

  const passes = CERTA.split('\n').filter((l) => /\bpass\b/.test(l));

  it('recusa quando falta, repete ou sai de ordem qualquer linha pass', () => {
    expect(passes).toHaveLength(21);
    passes.forEach((linha, i) => {
      expect(conferir(trocar(`${linha}\n`, '')).code, `sem: ${linha}`).toBe(1);
      const outra = passes[(i + 1) % passes.length]!;
      expect(conferir(trocar(linha, outra)).code, `trocada: ${linha}`).toBe(1);
    });
  });

  it('recusa saída vazia e uso errado', () => {
    expect(conferir('').code).toBe(1);
    expect(spawnSync('bash', [SCRIPT, '0', join(T, 'nao-existe')]).status).toBe(2);
    expect(spawnSync('bash', [SCRIPT, '0']).status).toBe(2);
  });
});
