/** Reads one page in a thread of its own. See `articleReader.ts`. */
import {parentPort, workerData} from 'node:worker_threads';
import {ArticleError, decodeHtml, readArticle} from './article';
import type {ReaderAnswer, ReaderInput} from './articleReader';

const {bytes, charset, url} = workerData as ReaderInput;
const answer = (message: ReaderAnswer): void => parentPort!.postMessage(message);
readArticle(decodeHtml(bytes, charset), url).then(
  (article) => answer({article}),
  (error: unknown) => answer(error instanceof ArticleError ? {refused: error.message} : {failed: String(error)}),
);
