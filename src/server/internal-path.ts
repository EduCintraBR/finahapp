const BASE = 'http://interno.invalid';

/**
 * Caminho do próprio site para onde voltar depois de uma tela ou ação, ou `null` quando o valor não serve.
 * Devolve a entrada original, sem normalizar; quem chama decide a volta padrão.
 */
export function internalReturnPath(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 2048) return null;
  if (!v.startsWith('/') || v.startsWith('//')) return null;
  if (/[\\\u0000-\u0020\u007f]/.test(v)) return null;
  if (v.split(/[?#]/, 1)[0]!.includes('//')) return null;
  let u: URL;
  try {
    u = new URL(v, BASE);
  } catch {
    return null;
  }
  if (u.origin !== BASE || u.pathname.startsWith('//')) return null;
  return v;
}
