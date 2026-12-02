'use client';

import { useEffect } from 'react';

/**
 * Rola até a âncora do endereço (ex.: `/cartoes#beneficios`) quando a tela termina de carregar.
 *
 * Com `loading.tsx`, a navegação mostra o esqueleto primeiro e o Next.js tenta rolar até a âncora nele, onde ela
 * ainda não existe; quando o conteúdo chega, ninguém rola de novo. Este componente, dentro do conteúdo, refaz a
 * rolagem uma vez ao montar.
 */
export function ScrollToHash() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);
  return null;
}
