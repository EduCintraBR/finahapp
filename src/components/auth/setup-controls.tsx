import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

// Link comum: /sair só pode ser chamado quando a pessoa escolher sair, nunca por prefetch.
export function SetupLink({ href, children }: { href: '/sair' | '/convite'; children: ReactNode }) {
  return (
    <a
      href={href}
      className="mx-auto flex min-h-11 w-fit min-w-11 items-center justify-center text-center text-sm font-semibold underline decoration-rule-strong underline-offset-4 hover:decoration-2"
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
