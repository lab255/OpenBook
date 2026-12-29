/**
 * How much of the tool results the assistant's model gets to see again on each step. The
 * whole run is sent every time, and a small local model that is sent more than it can hold
 * loses its instructions or fails.
 */
import type {AiEngine} from './providers';

/** For a built-in model whose size isn't known: what 12 steps of 1,500 characters add up to. */
const DEFAULT_CHARS = 18_000;
/** What is left of a result that had to make room. */
const REST_CHARS = 200;

export interface ResultBudget {
  limit: number;
  size: (text: string) => number;
}

/** A careful estimate: about three letters to a token, and one for each character of other scripts. */
export function estimateTokens(text: string): number {
  // eslint-disable-next-line no-control-regex
  const others = text.replace(/[\u0000-\u024f]+/g, '').length;
  return Math.ceil((text.length - others) / 3) + others;
}

/** What fits beside `rest`, the parts of the prompt that always stay. Undefined means no limit. */
export function resultBudget({kind, contextTokens}: Pick<AiEngine, 'kind' | 'contextTokens'>, answerTokens: number, rest: string[]): ResultBudget | undefined {
  if (contextTokens) {
    const taken = Math.min(answerTokens, contextTokens / 4) + rest.reduce((n, text) => n + estimateTokens(text), 0);
    return {limit: Math.max(300, Math.floor(contextTokens - taken)), size: estimateTokens};
  }
  return kind === 'llama' || kind === 'mlx' ? {limit: DEFAULT_CHARS, size: (text) => text.length} : undefined;
}

const RESULT = /^(?:APPROVED by the user\. )?TOOL RESULT \([^\n]*\n/;

/** Shorten results until they fit, the oldest first. Each one says so. The rest of the trace stays. */
export function fitResults(trace: readonly string[], budget: ResultBudget | undefined): string[] {
  const out = [...trace];
  if (!budget) return out;
  const {limit, size} = budget;
  const results = out.flatMap((line, at) => (RESULT.test(line) ? [at] : []));
  let total = results.reduce((n, at) => n + size(out[at]), 0);
  for (const at of results) {
    if (total <= limit) break;
    const [head] = RESULT.exec(out[at])!;
    const body = out[at].slice(head.length);
    const before = size(out[at]);
    // The newest is what the model works with now, so it keeps all there is room for.
    let keep = REST_CHARS;
    if (at === results.at(-1)) keep = Math.max(keep, Math.floor(body.length * (limit - (total - before)) / before) - 100);
    if (body.length <= keep + 100) continue;
    const part = [...body.slice(0, keep)].filter((character) => !/^[\ud800-\udfff]$/.test(character)).join('');
    out[at] = `${head}${part}\n[Shortened to make room: the first ${keep} of ${body.length} characters are left.]`;
    total += size(out[at]) - before;
  }
  return out;
}
