import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { psqlDoPapel } from './psql-papel';

// Roda o restore.sh real com psql, pg_restore e age de mentira. Os "bancos" são arquivos em bancos/: o dump falso traz as
// linhas do retrato, então restaurar e comparar mexem em conteúdo de verdade. O pg_restore falso ACEITA dump cortado, de
// propósito: quem tem que perceber o corte é o restore.sh. Postgres, age e busybox de verdade: scripts/compose-smoke.sh.

const HH = '22222222-2222-4222-8222-222222222222';
const NOME = 'hh_familia_a-20261213-030000.dump';
const CHAVE = 'CHAVE-PRIVADA-FALSA-1';
const MARCA = 'MARCA-DO-DUMP-FALSO';
const LINHAS = ['tabela public.users 2', 'tabela public.transactions 40', 'conta 1 987654321'] as const;
const DUMP = [MARCA, ...LINHAS, ''].join('\n');
const CORTADO = [MARCA, ...LINHAS.slice(0, 2), ''].join('\n');

const soma = (conteudo: string) => createHash('sha256').update(conteudo).digest('hex');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'restore-seguro-'));
  dirs.push(dir);
  const daily = path.join(dir, 'backups/households', HH, 'daily');
  const somas = path.join(dir, 'backups/households', HH, 'somas');
  const offsite = path.join(dir, 'offsite');
  for (const d of ['bin', 'bancos', 'tmp', 'offsite']) mkdirSync(path.join(dir, d));
  mkdirSync(daily, { recursive: true });
  mkdirSync(somas, { recursive: true });

  for (const name of ['restore.sh', 'banco-novo.sh', 'restauracao.sh']) {
    const source = readFileSync(path.join('docker/backup', name), 'utf8');
    writeFileSync(
      path.join(dir, name),
      // pipefail: o sh do contêiner (busybox) aceita, o do CI pode não aceitar, o bash sempre.
      source
        .replace('#!/bin/sh', '#!/bin/bash')
        .replaceAll('/tmp', path.join(dir, 'tmp'))
        .replaceAll('/backups', path.join(dir, 'backups')),
    );
    chmodSync(path.join(dir, name), 0o755);
  }
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(dir, 'bin', name), 0o755);
  };
  // Procura a chave e o conteúdo do dump em todo arquivo do "disco", menos os de entrada (backups/ e offsite/).
  stub(
    'procurar-marcas',
    `find "$RAIZ/tmp" "$RAIZ/bancos" "$RAIZ/status" -type f -exec grep -l -e "$CHAVE" -e "$MARCA" {} + 2>/dev/null >> "$RAIZ/vazou"
true`,
  );
  stub(
    'psql',
    `echo "psql $*" >> "$RAIZ/status/chamadas"
banco=""; anterior=""
for a; do [ "$anterior" != -d ] || banco="$a"; anterior="$a"; done
citado() { printf '%s' "$1" | sed -n "s/.*$2\\([a-z0-9_]*\\).*/\\1/p"; }
case "$*" in
  *"d.datname = "*)
    if [ -e "$RAIZ/bancos/$(citado "$*" "d.datname = '")" ]; then echo t; else echo f; fi ;;
  *"create database"*)
    b="$(citado "$*" 'create database "')"
    [ ! -e "$RAIZ/bancos/$b" ] || exit 1
    : > "$RAIZ/bancos/$b" ;;
  *"drop database"*) rm -f "$RAIZ/bancos/$(citado "$*" 'drop database if exists "')" ;;
  *"pg_database where datname"*) echo 1 ;;
  *to_regclass*) echo 1 ;;
  *"from public.households"*) echo "${HH}|hh_familia_a" ;;
  *has_database_privilege*) echo f ;;
  *retrato.sql*) cat "$RAIZ/bancos/$banco" ;;${psqlDoPapel('$RAIZ/status/sql')}
esac`,
  );
  stub(
    'pg_restore',
    `echo "pg_restore $*" >> "$RAIZ/status/chamadas"
echo "$PGUSER $PGPASSWORD" >> "$RAIZ/status/logins"
for a; do case "$a" in --dbname=*) banco="\${a#--dbname=}" ;; -*) ;; *) arquivo="$a" ;; esac; done
if [ -n "\${arquivo:-}" ]; then dump="$(cat "$arquivo")"; else dump="$(cat)"; fi
procurar-marcas
printf '%s\\n' "$dump" | grep -v "$MARCA" > "$RAIZ/bancos/$banco"
true`,
  );
  // Como o age de verdade: chave errada não abre nada; arquivo cortado solta o começo e só depois falha.
  stub(
    'age',
    `echo "age $*" >> "$RAIZ/status/chamadas"
[ "$1 $2 $3" = "--decrypt --identity -" ] || exit 9
chave="$(cat)"
procurar-marcas
[ "$chave" = "$CHAVE" ] || { echo "age: error: no identity matched any of the recipients" >&2; exit 1; }
grep -v '^FIM-CIFRADO$' "$4"
grep -q '^FIM-CIFRADO$' "$4"`,
  );
  mkdirSync(path.join(dir, 'status'));

  writeFileSync(path.join(daily, NOME), DUMP);
  const retrato = path.join(daily, NOME.replace('.dump', '.retrato'));
  const gravarRetrato = (linhas: readonly string[]) =>
    writeFileSync(retrato, ['data 2026-12-13', 'tipo familia', ...linhas, ''].join('\n'));
  gravarRetrato(LINHAS);
  // O banco em uso já andou desde o backup: a comparação não pode olhar para ele.
  const banco = (nome: string) => path.join(dir, 'bancos', nome);
  writeFileSync(banco('hh_familia_a'), 'tabela public.users 3\n');

  const cifrado = path.join(offsite, `${NOME}.age`);
  writeFileSync(cifrado, `${DUMP}FIM-CIFRADO\n`);

  return {
    dir,
    dump: path.join(daily, NOME),
    cifrado,
    retrato,
    somas: path.join(somas, NOME.replace('.dump', '.sha256')),
    banco,
    bancos: () => readdirSync(path.join(dir, 'bancos')).sort(),
    gravarRetrato,
    run: (args: string[], input = '', env: Record<string, string> = {}) => {
      const chamadas = path.join(dir, 'status/chamadas');
      writeFileSync(chamadas, '');
      writeFileSync(path.join(dir, 'vazou'), '');
      const res = spawnSync(path.join(dir, 'restore.sh'), args, {
        encoding: 'utf8',
        input,
        env: {
          ...process.env,
          PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
          RAIZ: dir,
          TMPDIR: path.join(dir, 'tmp'),
          CHAVE,
          MARCA,
          PGDATABASE: 'finah',
          ...env,
        },
      });
      const calls = readFileSync(chamadas, 'utf8');
      spawnSync(path.join(dir, 'bin/procurar-marcas'), {
        env: { ...process.env, RAIZ: dir, CHAVE, MARCA },
      });
      return {
        code: res.status,
        out: res.stdout + res.stderr,
        calls,
        vazou: readFileSync(path.join(dir, 'vazou'), 'utf8'),
      };
    },
  };
}

const PELA_ENTRADA = ['--alvo', HH, '--dump', NOME];
const COM_CHAVE = { AGE_IDENTITY: '/dev/stdin' };

describe('restore.sh: só banco novo, sem chave no disco e com prova do conteúdo (EDU-142)', () => {
  it('R2: recusa destino que já existe, mesmo fora da lista do central, e não mexe nele', () => {
    const s = sandbox();
    writeFileSync(s.banco('hh_antigo'), 'dados antigos\n');

    const antigo = s.run([s.dump, 'hh_antigo']);
    expect(antigo.code).toBe(1);
    expect(antigo.out).toContain('já existe e não foi alterado: escolha outro nome');
    expect(antigo.calls).not.toContain('drop database');
    expect(antigo.calls).not.toContain('create database');
    expect(readFileSync(s.banco('hh_antigo'), 'utf8')).toBe('dados antigos\n');

    expect(s.run([s.dump, 'hh_teste']).code).toBe(0);
    const conteudo = readFileSync(s.banco('hh_teste'), 'utf8');
    const repetido = s.run([s.dump, 'hh_teste']);
    expect(repetido.code).toBe(1);
    expect(repetido.calls).not.toContain('drop database');
    expect(readFileSync(s.banco('hh_teste'), 'utf8')).toBe(conteudo);
  });

  it('R4: compara com o retrato, não com o banco em uso, e uma linha ou um saldo diferente não passa', () => {
    const s = sandbox();
    const certo = s.run([s.dump, 'hh_certo']);
    expect(certo.out).toContain('igual ao retrato do backup');
    expect(certo.code).toBe(0);

    // Banco em uso igual ao dump: se a comparação fosse com ele, os casos abaixo passariam.
    writeFileSync(s.banco('hh_familia_a'), `${LINHAS.join('\n')}\n`);
    for (const [linhas, mensagem] of [
      [[LINHAS[0], 'tabela public.transactions 41', LINHAS[2]], 'retrato 41 linhas, restaurado 40, falhou'],
      [[LINHAS[0], LINHAS[1], 'conta 1 987654322'], 'saldos: 1 conferidos, 1 diferentes, falhou'],
    ] as const) {
      s.gravarRetrato(linhas);
      const res = s.run([s.dump, 'hh_diferente']);
      expect(res.code).toBe(1);
      expect(res.out).toContain(mensagem);
      expect(res.out).not.toContain('98765432');
      expect(s.bancos()).toEqual(['hh_certo', 'hh_familia_a']);
    }
  });

  it('R14: nem a chave nem o dump aberto ficam no disco, durante ou depois, pelos dois caminhos', () => {
    const s = sandbox();
    const comChave = s.run(['--alvo', HH, s.cifrado, 'hh_chave'], `${CHAVE}\n`, COM_CHAVE);
    expect(comChave.out).toContain('igual ao retrato do backup');
    expect(comChave.code).toBe(0);
    expect(comChave.vazou).toBe('');
    expect(comChave.calls).not.toContain(CHAVE);
    expect(comChave.out).not.toContain(CHAVE);

    const aberto = s.run([...PELA_ENTRADA, '-', 'hh_entrada'], DUMP);
    expect(aberto.out).toContain('igual ao retrato do backup');
    expect(aberto.code).toBe(0);
    expect(aberto.vazou).toBe('');
    expect(readdirSync(path.join(s.dir, 'tmp'))).toEqual([]);
  });

  it('R14: recusa chave em arquivo, e .age sem chave, antes de criar o banco', () => {
    const s = sandbox();
    const arquivo = path.join(s.dir, 'offsite/age.key');
    writeFileSync(arquivo, CHAVE);
    const emArquivo = s.run(['--alvo', HH, s.cifrado, 'hh_chave'], '', { AGE_IDENTITY: arquivo });
    expect(emArquivo.code).toBe(1);
    expect(emArquivo.out).toContain('a chave privada não pode vir de um arquivo');
    expect(emArquivo.calls).toBe('');

    const semChave = s.run(['--alvo', HH, s.cifrado, 'hh_chave']);
    expect(semChave.code).toBe(1);
    expect(semChave.out).toContain('decifre fora do servidor');
    expect(semChave.calls).not.toContain('create database');
  });

  it('R15: .age cortado ou chave errada falha, mesmo sem retrato e sem soma, e apaga só o banco novo', () => {
    const s = sandbox();
    const args = ['--alvo', HH, '--sem-retrato', s.cifrado, 'hh_novo'];
    expect(s.run(args, CHAVE, COM_CHAVE).code).toBe(0);
    rmSync(s.banco('hh_novo'));

    const errada = s.run(args, 'OUTRA-CHAVE', COM_CHAVE);
    expect(errada.code).toBe(1);
    expect(errada.out).toContain('no identity matched');
    expect(errada.out).toContain('"hh_novo", criado nesta execução, foi apagado');
    expect(s.bancos()).toEqual(['hh_familia_a']);

    writeFileSync(s.cifrado, CORTADO);
    const cortado = s.run(args, CHAVE, COM_CHAVE);
    expect(cortado.code).toBe(1);
    expect(cortado.calls).toContain('pg_restore');
    expect(cortado.vazou).toBe('');
    expect(s.bancos()).toEqual(['hh_familia_a']);
  });

  it.each([
    ['sem o alvo', ['--dump', NOME, '-', 'hh_novo'], 'informe de quem é o dump'],
    [
      'sem o alvo, mesmo com a soma',
      ['--sem-retrato', '--sha256', soma(DUMP), '--dump', NOME, '-', 'hh_novo'],
      'informe de quem é o dump',
    ],
    ['sem o nome do dump', ['--alvo', HH, '-', 'hh_novo'], 'informe o nome do dump'],
    ['com alvo inválido', ['--alvo', '../x', '--dump', NOME, '-', 'hh_novo'], 'alvo inválido'],
    ['com caminho no nome', ['--alvo', HH, '--dump', `../${NOME}`, '-', 'hh_novo'], 'nome de dump inválido'],
    ['sem retrato e sem a soma', ['--sem-retrato', ...PELA_ENTRADA, '-', 'hh_novo'], '--sha256'],
    ['com soma inválida', ['--sha256', 'abc', ...PELA_ENTRADA, '-', 'hh_novo'], '--sha256 inválido'],
  ])('R23: "-" %s é recusado antes de criar o banco', (_caso, args, mensagem) => {
    const s = sandbox();
    const res = s.run(args, DUMP);
    expect(res.code).toBe(1);
    expect(res.out).toContain(mensagem);
    expect(res.calls).not.toContain('create database');
    expect(res.calls).not.toContain('pg_restore');
  });

  it('R23: entrada cortada (o age falhou do outro lado) não passa e o banco novo é apagado', () => {
    const s = sandbox();
    const semRetrato = ['--sem-retrato', '--sha256', soma(DUMP), ...PELA_ENTRADA, '-', 'hh_novo'];
    for (const args of [[...PELA_ENTRADA, '-', 'hh_novo'], semRetrato]) {
      for (const entrada of [CORTADO, '']) {
        const res = s.run(args, entrada);
        expect(res.code).toBe(1);
        expect(s.bancos()).toEqual(['hh_familia_a']);
      }
      expect(s.run(args, DUMP).code).toBe(0);
      rmSync(s.banco('hh_novo'));
    }
  });

  it('soma guardada: confere quando existe, avisa quando falta e recusa arquivo alterado antes de criar o banco', () => {
    const s = sandbox();
    expect(s.run([s.dump, 'hh_sem_soma']).out).toContain('AVISO: sem soma SHA-256 guardada');

    const cifrado = readFileSync(s.cifrado, 'utf8');
    writeFileSync(s.somas, `${soma(DUMP)}  ${NOME}\n${soma(cifrado)}  ${NOME}.age\n`);
    const certa = s.run([s.dump, 'hh_com_soma']);
    expect(certa.code).toBe(0);
    expect(certa.out).not.toContain('AVISO');
    const certaCifrada = s.run(['--alvo', HH, s.cifrado, 'hh_cifrado'], CHAVE, COM_CHAVE);
    expect(certaCifrada.code).toBe(0);
    expect(certaCifrada.out).not.toContain('AVISO');

    writeFileSync(s.cifrado, `${cifrado}a mais\n`);
    writeFileSync(s.dump, `${DUMP}a mais\n`);
    for (const [args, entrada, env] of [
      [[s.dump, 'hh_alterado'], '', {}],
      [['--alvo', HH, s.cifrado, 'hh_alterado'], CHAVE, COM_CHAVE],
    ] as const) {
      const res = s.run([...args], entrada, env);
      expect(res.code).toBe(1);
      expect(res.out).toContain('a soma SHA-256 não confere');
      expect(res.calls).not.toContain('create database');
    }

    const outra = s.run(['--sha256', soma('outro'), ...PELA_ENTRADA, '-', 'hh_alterado'], DUMP);
    expect(outra.code).toBe(1);
    expect(outra.out).toContain('--sha256 é diferente da soma guardada');

    writeFileSync(s.somas, 'lixo\n');
    const ilegivel = s.run([s.dump, 'hh_alterado']);
    expect(ilegivel.code).toBe(1);
    expect(ilegivel.out).toContain('não traz uma soma válida');
    expect(existsSync(s.banco('hh_alterado'))).toBe(false);
  });

  it('papel temporário: senha nova a cada execução, que não passa por argumento, saída nem arquivo (EDU-153)', () => {
    const s = sandbox();
    const rodadas = ['hh_um', 'hh_dois'].map((destino) => s.run([s.dump, destino]));
    const logins = readFileSync(path.join(s.dir, 'status/logins'), 'utf8').trim().split('\n');
    expect(logins).toHaveLength(2);
    expect(new Set(logins).size).toBe(2);
    for (const [i, login] of logins.entries()) {
      expect(login).toMatch(/^finah_restauracao_[0-9a-f]{16} [0-9a-f]{64}$/);
      const [papel, senha] = login.split(' ') as [string, string];
      const { code, out, calls } = rodadas[i]!;
      expect(code).toBe(0);
      expect(calls).toContain(`owner "${papel}"`);
      expect(calls).not.toContain(senha);
      expect(out).not.toContain(senha);
    }
    expect(readdirSync(path.join(s.dir, 'tmp'))).toEqual([]);
  });

  it('papel temporário: sem ele ou sem o finah_provisioner, para antes de criar o banco e não usa o superusuário (EDU-153)', () => {
    const s = sandbox();
    for (const [env, mensagem] of [
      [{ SEM_PAPEL: '1' }, 'não consegui criar o papel temporário'],
      [{ TEM_PROVISIONER: 'f' }, 'o papel finah_provisioner não existe neste servidor'],
    ] as const) {
      const res = s.run([s.dump, 'hh_novo'], '', env);
      expect(res.code).toBe(1);
      expect(res.out).toContain(mensagem);
      expect(res.calls).not.toContain('create database');
      expect(res.calls).not.toContain('pg_restore');
    }
  });

  it('só um ponto dos scripts restaura dump', () => {
    const usos = readdirSync('docker/backup')
      .filter((name) => name.endsWith('.sh'))
      .flatMap((name) =>
        readFileSync(path.join('docker/backup', name), 'utf8')
          .split('\n')
          .filter((linha) => /^[^#]*\bpg_restore\b.*--(dbname|exit-on-error)/.test(linha))
          .map(() => name),
      );
    expect(usos).toEqual(['restauracao.sh']);
  });
});
