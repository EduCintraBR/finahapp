import { cn } from '@/lib/utils';

/** QR do app autenticador. O fundo branco fica também no tema escuro: sem ele a câmera não lê. */
export function AuthenticatorQr({ src, alt }: { src: string; alt: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- QR gerado no servidor (data URL)
    <img src={src} alt={alt} width={220} height={220} className="mx-auto rounded-md bg-white p-2" />
  );
}

/** A chave do autenticador em texto corrido. */
export function AuthenticatorKey({ secret, className }: { secret: string; className?: string }) {
  return (
    <code data-testid="totp-secret" className={cn('font-mono break-all', className)}>
      {secret}
    </code>
  );
}

/**
 * A chave em blocos de 4: quatro por linha, ou dois quando a letra grande não deixa caber (cada par só desce inteiro).
 * O espaço entre os blocos é só desenho: o texto sai contínuo, e um toque seleciona a chave toda.
 */
export function AuthenticatorKeyBlocks({ secret }: { secret: string }) {
  const pairs = secret.match(/.{1,8}/g) ?? [];
  return (
    <code
      data-testid="totp-secret"
      className="block rounded-md border bg-background p-2 text-center font-mono text-sm select-all"
    >
      {pairs.map((pair, i) => (
        <span key={i} className="inline-block w-[max(50%,11ch)]">
          {pair.match(/.{1,4}/g)!.map((block, j) => (
            <span key={j} className="inline-block w-1/2">
              {block}
            </span>
          ))}
        </span>
      ))}
    </code>
  );
}
