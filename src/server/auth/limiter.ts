import { LoginRateLimiter } from './rate-limit';

const globalForLimiter = globalThis as unknown as {
  __finahLoginLimiter?: LoginRateLimiter;
  __finahInviteLimiter?: LoginRateLimiter;
};

/** Um limitador só por processo, compartilhado entre a 1ª etapa (senha) e o authorize (senha + código). */
export function loginLimiter(): LoginRateLimiter {
  return (globalForLimiter.__finahLoginLimiter ??= new LoginRateLimiter());
}

/** Limite do aceite de convite, separado do login: 5 falhas por convite e 20 por IP em 15 min. */
export function inviteLimiter(): LoginRateLimiter {
  return (globalForLimiter.__finahInviteLimiter ??= new LoginRateLimiter());
}
