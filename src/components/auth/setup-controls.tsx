import type { ReactNode } from 'react';
import { signOutAction } from '@/app/sair/actions';
import { Button } from '@/components/ui/button';

// A saída só pode ser chamada quando a pessoa escolher sair, nunca por prefetch.
export function SetupSignOut({ children, outline = false }: { children: ReactNode; outline?: boolean }) {
  return (
    <form action={signOutAction}>
      <Button
        type="submit"
        variant={outline ? 'outline' : 'link'}
        className={
          outline ? 'w-full' : 'mx-auto flex h-auto min-h-11 min-w-11 font-semibold whitespace-normal'
        }
      >
        {children}
      </Button>
    </form>
  );
}

export function SetupLink({ href, children }: { href: '/convite'; children: ReactNode }) {
  return (
    <a
      href={href}
      className="mx-auto flex min-h-11 w-fit min-w-11 items-center justify-center text-center text-sm font-semibold underline underline-offset-4 hover:decoration-2"
    >
      {children}
    </a>
  );
}

export function SetupButton({
  pending,
  disabled,
  busyLabel,
  children,
  onClick,
}: {
  pending: boolean;
  disabled?: boolean;
  busyLabel: string;
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <Button
      type={onClick ? 'button' : 'submit'}
      className="h-auto min-h-11 w-full py-2 whitespace-normal"
      disabled={pending || disabled}
      aria-busy={pending}
      onClick={onClick}
    >
      {pending ? busyLabel : children}
    </Button>
  );
}
