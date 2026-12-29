// @ts-expect-error UI declarations deliberately omit Node; Vitest runs in Node.
import {setFlagsFromString} from 'node:v8';
// @ts-expect-error UI declarations deliberately omit Node; Vitest runs in Node.
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';

/**
 * A browser keeps an observer for as long as it watches something. Before 20.11, happy-dom
 * could lose its callback, so whether a test saw a change depended on when memory was
 * tidied up. If an update brings that back, this fails every time instead of now and then.
 */
it('keeps telling an observer about changes after memory is tidied up', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const watched = document.createElement('div');
  let told = 0;
  const observer = new MutationObserver(() => { told += 1; });
  observer.observe(watched, {attributes: true});
  // What was made in the running task isn't collected before that task ends.
  await new Promise((resolve) => setTimeout(resolve));
  collect();
  watched.setAttribute('title', 'changed');
  await Promise.resolve();
  expect(told).toBe(1);
  observer.disconnect();
});
