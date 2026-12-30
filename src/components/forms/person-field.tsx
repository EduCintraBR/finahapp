import { Field, NativeSelect } from '@/components/forms/fields';
import { type People, personFieldMode, personName } from '@/domain/people';
import { cn } from '@/lib/utils';

/**
 * Campo "De quem é" (EDU-107). Com 2 pessoas ativas, seletor com `Casal` e as ativas (nunca quem saiu).
 * Valor de quem saiu: texto só leitura. Com 1 pessoa: nada na tela. Nos dois últimos, o valor que já estava segue
 * num campo escondido (esconder não apaga).
 */
export function PersonField({
  people,
  id,
  defaultValue,
  name = 'beneficiaryUserId',
  className,
}: {
  people: People;
  id: string;
  defaultValue: string | null | undefined;
  name?: string;
  className?: string;
}) {
  const value = defaultValue ?? '';
  const mode = personFieldMode(people, defaultValue);
  if (mode === 'hidden') return <input type="hidden" name={name} value={value} />;
  if (mode === 'readonly') {
    return (
      <div className={cn('space-y-1.5', className)}>
        <p className="text-sm leading-none font-medium">De quem é</p>
        <p id={id} className="py-2 text-base break-words pointer-fine:text-sm">
          {personName(people, value)}
        </p>
        <input type="hidden" name={name} value={value} />
      </div>
    );
  }
  return (
    <Field label="De quem é" htmlFor={id} className={className}>
      <NativeSelect id={id} name={name} defaultValue={value}>
        <option value="">Casal</option>
        {people.active.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

/** Colunas da linha que divide espaço com "De quem é": sem o seletor, o vizinho ocupa a linha toda. */
export const personRowCols = (people: People, value: string | null | undefined) =>
  personFieldMode(people, value) === 'select' ? 'grid-cols-2' : 'grid-cols-1';
