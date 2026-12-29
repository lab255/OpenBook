/**
 * Reading a page apart from the server's own work. The page is untrusted, and some pages keep
 * the parser busy for minutes inside one step that nothing can interrupt. So it gets a thread
 * of its own, which is ended when it takes too long.
 */
import {Worker, type WorkerOptions} from 'node:worker_threads';
import type {Article} from './article';
import {articleWorkerCode} from './articleWorkerCode';
import {ArticleError, tooComplex} from './webHtml';

const READ_MS = 5_000;
const AT_ONCE = 2;

export interface ReaderInput {
  bytes: Uint8Array;
  charset?: string;
  /** Where the page was found. */
  url: string;
}
export type ReaderAnswer = {article: Article} | {refused: string} | {failed: string};

let running = 0;
const waiting: Array<() => void> = [];

const start = (options: WorkerOptions): Worker => {
  if (articleWorkerCode) return new Worker(articleWorkerCode, {...options, eval: true, execArgv: []});
  // Not inside `new Worker(…)`: Vite would take that for a browser worker and refuse this file.
  const source = new URL('./articleWorker.ts', import.meta.url);
  return new Worker(source, options);
};

function inThread(input: ReaderInput, limit: number): Promise<ReaderAnswer> {
  // It needs nothing of this process, so it gets nothing: the page's text goes in, blocks come out.
  const worker = start({workerData: input, env: {}, resourceLimits: {maxOldGenerationSizeMb: 512}});
  return new Promise<ReaderAnswer>((resolve, reject) => {
    const timer = setTimeout(() => reject(new RangeError('too slow')), limit);
    worker.once('message', resolve);
    worker.once('error', reject); // out of memory, for example
    worker.once('exit', () => reject(new Error('the reader stopped')));
    worker.once('message', () => clearTimeout(timer));
    worker.once('exit', () => clearTimeout(timer));
  }).finally(() => worker.terminate());
}

/** Read the article out of a page, within about five seconds. At most two pages at a time. */
export async function readArticleApart(input: ReaderInput, limit = READ_MS): Promise<Article> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  let answer: ReaderAnswer;
  try {
    answer = await inThread(input, limit);
  } catch {
    return tooComplex();
  } finally {
    const next = waiting.shift();
    if (next) next(); // it takes this place
    else running -= 1;
  }
  if ('article' in answer) return answer.article;
  if ('refused' in answer) throw new ArticleError(answer.refused);
  throw new Error(answer.failed);
}
