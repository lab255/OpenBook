import {describe, expect, it} from 'vitest';
import {estimateTokens, fitResults, resultBudget} from './resultBudget';

const step = (n: number, text: string): string[] => [`Assistant: {"tool":"read_page","args":{"offset":${n}}}`, `TOOL RESULT (read_page):\n${text}`];
const sizeOf = (trace: string[]): number => trace.filter((line) => /TOOL RESULT/.test(line)).join('').length;

describe('the room for tool results', () => {
  it('is what fits beside the instructions and the answer when the size of the model is known', () => {
    const budget = resultBudget({kind: 'llama', contextTokens: 8192}, 8000, ['x'.repeat(6000)])!;
    expect(budget.limit).toBe(8192 - 2048 - 2000);
    expect(budget.size('x'.repeat(300))).toBe(100);
    expect(estimateTokens('走れメロス')).toBe(5);
  });

  it('is the old total for a built-in model of unknown size, and no limit for others', () => {
    expect(resultBudget({kind: 'mlx'}, 8000, [])?.limit).toBe(18_000);
    expect(resultBudget({kind: 'llama'}, 8000, [])?.limit).toBe(18_000);
    expect(resultBudget({kind: 'anthropic'}, 8000, [])).toBeUndefined();
  });

  it('shortens the oldest results first, says so, and keeps the calls', () => {
    const trace = Array.from({length: 12}, (_, n) => step(n, `Part ${n}. ${'word '.repeat(880)}`)).flat();
    const fitted = fitResults(trace, resultBudget({kind: 'llama'}, 8000, []));
    expect(sizeOf(trace)).toBeGreaterThan(50_000);
    expect(sizeOf(fitted)).toBeLessThanOrEqual(18_000);
    expect(fitted).toHaveLength(trace.length);
    expect(fitted[0]).toBe(trace[0]);
    expect(fitted[1]).toMatch(/^TOOL RESULT \(read_page\):\nPart 0\. [\s\S]*\[Shortened to make room: the first 200 of \d+ characters are left\.\]$/);
    expect(fitted.at(-1)).toBe(trace.at(-1));
    expect(fitResults(trace, undefined)).toEqual(trace);
  });

  it('shortens the newest only when it does not fit by itself', () => {
    const fitted = fitResults(step(0, '走'.repeat(9000)), resultBudget({kind: 'llama', contextTokens: 4096}, 8000, ['x'.repeat(3000)]));
    expect(estimateTokens(fitted[1])).toBeLessThanOrEqual(4096 - 1024 - 1000);
    expect(estimateTokens(fitted[1])).toBeGreaterThan(1500);
  });
});
