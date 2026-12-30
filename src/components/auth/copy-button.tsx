'use client';

import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';

const COPIED_MS = 3000;

/**
 * Copia `value` e avisa no próprio botão, por 3 s. Se o navegador negar, `failed` fica na tela até a próxima tentativa.
 * O valor nunca vai para log, endereço ou armazenamento.
 */
export function CopyButton({
  value,
  label,
  copied,
  failed,
}: {
  value: string;
  label: string;
  copied: string;
  failed: string;
}) {
  // objeto novo a cada toque: copiar de novo recomeça a contagem
  const [result, setResult] = useState<{ ok: boolean } | null>(null);
  useEffect(() => {
    if (!result?.ok) return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult({ ok: true });
    } catch {
      // sem permissão, ou página sem HTTPS (aí `navigator.clipboard` nem existe)
      setResult({ ok: false });
    }
  }

  return (
    <div>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-11 w-full py-2 whitespace-normal"
        data-success={result?.ok ? '' : undefined}
        onClick={copy}
      >
        {result?.ok ? (
          <>
            <Check aria-hidden="true" />
            {copied}
          </>
        ) : (
          label
        )}
      </Button>
      <p role="status" className={result?.ok === false ? 'mt-2 text-sm' : 'sr-only'}>
        {result && (result.ok ? copied : failed)}
      </p>
    </div>
  );
}
