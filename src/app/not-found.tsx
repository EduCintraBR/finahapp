import { NotFoundState } from '@/components/errors/not-found-state';

/** Rota inexistente fora do layout autenticado. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
      <NotFoundState />
    </main>
  );
}
