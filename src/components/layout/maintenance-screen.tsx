import { LogOut, Wrench } from 'lucide-react';
import { signOut } from '@/auth';
import { Button } from '@/components/ui/button';

/**
 * Aviso "Em manutenção" da Família atrasada (EDU-128, M2): só o texto genérico e o botão Sair, sem versão, migração
 * nem nome do banco. Mesmo ritmo do NotFoundState.
 */
export function MaintenanceNotice() {
  async function logout() {
    'use server';
    await signOut({ redirectTo: '/login' });
  }

  return (
    <section
      aria-labelledby="maintenance-title"
      className="mx-auto flex w-full max-w-md flex-col items-center gap-4 px-2 py-10 text-center"
      data-testid="maintenance-state"
    >
      <div className="flex size-12 items-center justify-center rounded-md border border-rule-strong text-foreground">
        <Wrench className="size-6" aria-hidden />
      </div>
      <div className="space-y-1.5">
        <h1
          id="maintenance-title"
          className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]"
        >
          Em manutenção
        </h1>
        <p className="text-sm text-muted-foreground">
          Estamos atualizando os dados da sua Família. Tente de novo em alguns minutos.
        </p>
      </div>
      <form action={logout} className="w-full sm:w-auto">
        <Button type="submit" variant="outline" size="lg" className="w-full sm:w-auto">
          <LogOut aria-hidden /> Sair
        </Button>
      </form>
    </section>
  );
}

/** Tela cheia, no lugar do shell do app (sem menu nem cabeçalho). */
export function MaintenanceScreen() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
      <MaintenanceNotice />
    </main>
  );
}
