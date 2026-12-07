import { NotFoundState } from '@/components/errors/not-found-state';

/** Item ou rota inexistente dentro do app: mantém o cabeçalho e a navegação utilizáveis. */
export default function AppNotFound() {
  return <NotFoundState />;
}
