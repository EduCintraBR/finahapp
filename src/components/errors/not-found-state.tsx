import Link from 'next/link';
import { FileQuestion, House } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Estado 404 na linguagem Concreto (DESIGN.md §8): mesmo ritmo do ErrorState, sem detalhe técnico nem jargão,
 * com volta direta ao Início em alvo de 44px.
 */
export function NotFoundState() {
  return (
    <section
      aria-labelledby="not-found-title"
      className="mx-auto flex w-full max-w-md flex-col items-center gap-4 px-2 py-10 text-center"
      data-testid="not-found-state"
    >
      <div className="flex size-12 items-center justify-center rounded-md border border-rule-strong text-foreground">
        <FileQuestion className="size-6" aria-hidden />
      </div>
      <div className="space-y-1.5">
        <h1 id="not-found-title" className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">
          Página não encontrada
        </h1>
        <p className="text-sm text-muted-foreground">Este endereço não existe ou o item foi removido.</p>
      </div>
      <Button asChild size="lg" className="w-full sm:w-auto">
        <Link href="/">
          <House aria-hidden /> Voltar ao início
        </Link>
      </Button>
    </section>
  );
}
