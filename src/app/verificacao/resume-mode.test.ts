import { describe, expect, it } from 'vitest';
import { resumeMode } from './resume-mode';

describe('Retomada do cadastro', () => {
  it('só aceita valores exatos e não repetidos', () => {
    expect(resumeMode({})).toBeUndefined();
    expect(resumeMode({ chave: 'nova' })).toBeUndefined();
    expect(resumeMode({ retomada: ['1', '1'] })).toBeUndefined();
    expect(resumeMode({ retomada: '01' })).toBeUndefined();
    expect(resumeMode({ retomada: '1' })).toBe('mesma');
    expect(resumeMode({ retomada: '1', chave: 'Nova' })).toBe('mesma');
    expect(resumeMode({ retomada: '1', chave: ['nova', 'nova'] })).toBe('mesma');
    expect(resumeMode({ retomada: '1', chave: 'nova' })).toBe('nova');
  });
});
