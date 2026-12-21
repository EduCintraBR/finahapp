import type { NextConfig } from 'next';
import { withCn } from 'cn/next';
import { CN_BUILD_OPTIONS } from './src/lib/cn-build';
import { SECURITY_HEADERS } from './src/lib/csp';

const nextConfig: NextConfig = {
  output: 'standalone',
  // O E2E usa outra pasta para rodar ao lado do `pnpm dev` do dia a dia.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  // O botão flutuante do dev tools fica em cima da navegação inferior no celular.
  devIndicators: false,
  // Sem sharp no container: os ícones são PNG gerados em build, não há otimização de imagem.
  images: { unoptimized: true },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      { source: '/:path*', headers: SECURITY_HEADERS },
      // Depois da regra global, que é `same-origin`: o endereço do convite não vai para lugar nenhum (EDU-104).
      { source: '/convite', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }] },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

// Compila as tabelas do `cn` (merge de classes) para as classes do projeto antes de cada build/dev: o navegador
// recebe só as tabelas, não o compilador do `cn/config` (~9 KB gzip por rota).
export default withCn(nextConfig, CN_BUILD_OPTIONS);
