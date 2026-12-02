import { GenericPageSkeleton } from '@/components/layout/page-skeletons';

// Primeira carga de qualquer tela do app (as principais têm esqueleto próprio).
export default function Loading() {
  return <GenericPageSkeleton />;
}
