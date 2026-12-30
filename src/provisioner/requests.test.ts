import { expect, it, vi } from 'vitest';
import { drain, UNSAVED_CLEANUP_PER_CYCLE } from './requests';

it('EDU-202: a limpeza para no teto do ciclo, quando não sobra nada ou no aviso de parada', async () => {
  expect(UNSAVED_CLEANUP_PER_CYCLE).toBe(5);
  const always = vi.fn().mockResolvedValue(true);
  expect(await drain(always, () => true, UNSAVED_CLEANUP_PER_CYCLE)).toBe(5);
  expect(always).toHaveBeenCalledTimes(5);

  const two = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
  expect(await drain(two, () => true, 5)).toBe(2);
  expect(two).toHaveBeenCalledTimes(3);

  let running = true;
  const stop = vi.fn(async () => {
    running = false;
    return true;
  });
  expect(await drain(stop, () => running, 5)).toBe(1);
  expect(stop).toHaveBeenCalledOnce();
});
