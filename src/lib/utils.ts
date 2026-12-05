import { createCn } from 'cn/config';

/**
 * `cn` (clsx + merge do Tailwind) com o tema do Concreto. Sem o `extend`, o merge lê `text-figure-*` como cor e
 * descarta `text-foreground`/`text-income` ao lado dele (e vice-versa), e não sabe que `ease-concreto` e
 * `shadow-overlay` substituem `ease-*` e `shadow-*`. Importe sempre daqui, nunca de `'cn'` direto (regra do ESLint).
 */
export const cn = createCn({
  extend: {
    theme: {
      text: ['figure-xl', 'figure-l', 'figure-m'],
      ease: ['concreto'],
      shadow: ['overlay'],
    },
  },
});
