import { NotFoundState } from '@/components/errors/not-found-state';

/**
 * Item inexistente numa página do app (`notFound()` dentro de `(app)`): o layout do grupo continua na tela, com o
 * cabeçalho e a navegação. URL que não existe cai no `not-found.tsx` da raiz, sem o layout do app.
 */
export default function AppNotFound() {
  return <NotFoundState />;
}
