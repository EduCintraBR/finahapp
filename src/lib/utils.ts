import { createCn } from 'cn/engine';
import tables from './cn-tables';

/**
 * `cn` (clsx + merge do Tailwind) com o tema do Concreto. As tabelas do merge são compiladas no build
 * (`withCn` no `next.config.ts`, opções em `cn-build.ts`) a partir das classes usadas no `src` e do `@theme` do
 * `globals.css`: o compilador do `cn/config` não vai para o navegador. Sem o tema, o merge lê `text-figure-*` como
 * cor e apaga `text-foreground`/`text-income` ao lado dele.
 * Importe sempre daqui, nunca de `'cn'` direto (regra do ESLint).
 */
export const cn = createCn(tables);
