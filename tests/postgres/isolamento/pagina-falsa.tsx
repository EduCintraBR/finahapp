/** Página errada de propósito, só para provar que o arnês acusa (EDU-90): lê `cartao` e não declara. */
export default async function PaginaFalsa({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const { cartao } = await searchParams;
  return <p>{cartao ? 'com cartão' : 'sem cartão'}</p>;
}
