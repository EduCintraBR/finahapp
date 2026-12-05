import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { ServiceWorkerRegister } from '@/components/pwa/service-worker-register';
import { SIDEBAR_INIT_SCRIPT } from '@/lib/sidebar';
import { THEME_COLOR, THEME_INIT_SCRIPT } from '@/lib/theme';
import { archivo } from './fonts';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Finah', template: '%s · Finah' },
  description: 'Controle financeiro do casal',
  applicationName: 'Finah',
  appleWebApp: { capable: true, title: 'Finah', statusBarStyle: 'default' },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // o padrão é escuro; o script do tema e o ThemeControls ajustam a cor quando o tema muda
  themeColor: THEME_COLOR.dark,
  colorScheme: 'dark light',
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  // nonce do CSP (src/proxy.ts): sem ele o navegador bloqueia o script inline do tema
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="pt-BR" data-theme="dark" className={archivo.variable} suppressHydrationWarning>
      <head>
        {/* antes da primeira pintura: aplica o tema e o menu lateral escolhidos neste aparelho (evita piscar) */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: `${THEME_INIT_SCRIPT};${SIDEBAR_INIT_SCRIPT}` }}
        />
      </head>
      <body className="min-h-dvh">
        {children}
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
