'use client';

import { useRouter } from 'next/navigation';
import { requestTourReplay } from '@/components/tour/guided-tour';
import { Button } from '@/components/ui/button';

/** "Ver o tour de novo" (EDU-163): leva ao Início e abre a parada 1. Não grava nada. */
export function TourReplayButton({ personKey }: { personKey: string }) {
  const router = useRouter();
  return (
    <Button
      type="button"
      variant="outline"
      className="w-full sm:w-auto"
      onClick={() => {
        requestTourReplay(personKey);
        router.push('/');
      }}
    >
      Ver o tour de novo
    </Button>
  );
}
