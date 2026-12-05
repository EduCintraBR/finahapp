import type { MetadataRoute } from 'next';
import { THEME_COLOR } from '@/lib/theme';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'Finah — Controle Financeiro do Casal',
    short_name: 'Finah',
    description: 'Conta, cartões e gastos do casal',
    lang: 'pt-BR',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: THEME_COLOR.dark,
    theme_color: THEME_COLOR.dark,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
