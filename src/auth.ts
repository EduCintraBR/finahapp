import NextAuth, { CredentialsSignin } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { getCentralDb } from '@/db/central-client';
import { authConfig } from './auth.config';
import { authenticate, clientIp } from './server/auth/authenticate';
import { loginLimiter } from './server/auth/limiter';
import { appKeys } from './server/auth/secret-box';

export class RateLimitedSignin extends CredentialsSignin {
  override code = 'rate_limited';
}

/** Senha e fatores certos, mas a conta ainda não tem Família pronta: não abre sessão. */
export class NoSessionSignin extends CredentialsSignin {
  override code = 'no_session';
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      credentials: { email: {}, password: {}, code: {} },
      async authorize(credentials, request) {
        const result = await authenticate(
          getCentralDb(),
          loginLimiter(),
          {
            email: credentials?.email,
            password: credentials?.password,
            code: credentials?.code,
            ip: clientIp(request.headers),
          },
          { ...appKeys(), nowMs: Date.now() },
        );
        if (result.ok) return result.user;
        if (result.reason === 'rate_limited') throw new RateLimitedSignin();
        if (result.reason === 'no_session') throw new NoSessionSignin();
        return null;
      },
    }),
  ],
});
