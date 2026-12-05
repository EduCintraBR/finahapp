import localFont from 'next/font/local';

/**
 * Archivo (Omnibus-Type, SIL OFL 1.1; licença em ./fonts/OFL.txt), variável em peso (100–900) e largura (62–125%).
 * Um WOFF2 só, recortado offline com latin + latin-ext (como refazer: DESIGN.md, seção Tipografia).
 * Self-hosted: o CSP é `font-src 'self'` e nada vai à rede no build nem em tempo de execução.
 * O next/font faz o preload só deste arquivo; a variável --font-archivo alimenta o --font-sans do globals.css.
 */
export const archivo = localFont({
  src: [{ path: './fonts/Archivo-Variable.woff2', weight: '100 900', style: 'normal' }],
  variable: '--font-archivo',
  display: 'swap',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  adjustFontFallback: 'Arial',
});
