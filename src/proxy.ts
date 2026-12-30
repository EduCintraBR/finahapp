import NextAuth from 'next-auth';
import { type NextFetchEvent, type NextRequest, NextResponse } from 'next/server';
import { getCentralDb } from '@/db/central-client';
import { validSession } from '@/server/auth/session-check';
import { authConfig, isPublicPath } from './auth.config';
import { buildCsp } from './lib/csp';
import { renewHideValues } from './lib/hide-values';
import { renewSessionOnlyOnPageLoad } from './lib/session-cookie';

const { auth } = NextAuth(authConfig);
const isHttps = () => (process.env.AUTH_URL ?? '').startsWith('https://');

/**
 * Exige sessão em tudo, exceto as rotas públicas de `isPublicPath`, /sair e os assets estáticos; confere se a sessão
 * ainda vale (senha trocada, "sair de todos os aparelhos", sessão de antes do 2FA → /sair) e põe o CSP com um nonce
 * novo em cada página. O Auth.js só aplica o `authorized` antes desta função quando ele devolve uma `Response` (o 401
 * das /api/ e o /login de quem já entrou): o `false` é ignorado, então o redirecionamento para o login é feito aqui.
 */
const guard = auth(async (req, _event: NextFetchEvent) => {
  const { pathname, search } = req.nextUrl;
  if (!req.auth?.user && !isPublicPath(pathname) && pathname !== '/sair') {
    const login = new URL('/login', req.nextUrl);
    login.searchParams.set('callbackUrl', `${pathname}${search}`); // só o caminho: nunca o host interno
    return NextResponse.redirect(login);
  }
  if (req.auth?.user && !isPublicPath(pathname) && pathname !== '/sair') {
    const valid = await validSession(getCentralDb(), req.auth.user.id, req.auth.sessionVersion);
    if (!valid) {
      if (pathname.startsWith('/api/')) {
        return Response.json({ ok: false, error: 'Sessão expirada.' }, { status: 401 });
      }
      return NextResponse.redirect(new URL('/sair', req.nextUrl));
    }
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp(nonce, {
    dev: process.env.NODE_ENV === 'development',
    https: isHttps(),
  });
  // o Next lê o CSP da requisição para pôr o nonce nos scripts dele; o layout lê o x-nonce para o script do tema
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set('Content-Security-Policy', csp);
  if (['/verificacao', '/preparando', '/api/preparo'].includes(pathname))
    res.headers.set('Cache-Control', 'no-store');
  return res;
});

/** Por fora do `auth`, que acrescenta o cookie de sessão à resposta depois da função acima. */
export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  const res = await guard(req, event);
  return res && renewHideValues(req, renewSessionOnlyOnPageLoad(req, res), isHttps());
}

export const config = {
  matcher: [
    '/((?!api/auth|api/health|_next/static|_next/image|icons/|favicon.ico|icon.svg|manifest.webmanifest|sw.js).*)',
  ],
};
