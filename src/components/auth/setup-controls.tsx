import type { ReactNode, Ref } from 'react';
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
  waiting,
  describedBy,
  busyLabel,
  children,
  onClick,
  ref,
}: {
  pending: boolean;
  disabled?: boolean;
  // Espera de um limite: o botão fica parado sem perder o foco (aria-disabled em vez de disabled).
  waiting?: boolean;
  describedBy?: string;
  busyLabel: string;
  children: ReactNode;
  onClick?: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={ref}
      type={onClick ? 'button' : 'submit'}
      className="h-auto min-h-11 w-full py-2 whitespace-normal"
      disabled={pending || disabled}
      aria-busy={pending}
      aria-disabled={waiting || undefined}
      aria-describedby={describedBy}
      onClick={waiting ? undefined : onClick}
    >
      {pending ? busyLabel : children}
    </Button>
  );
}
