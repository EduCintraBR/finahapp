import { HomeSkeleton } from '@/components/layout/page-skeletons';

// O Início fica num grupo próprio só para ter este esqueleto; o (app)/loading.tsx é o das outras telas.
export default function Loading() {
  return <HomeSkeleton />;
}
