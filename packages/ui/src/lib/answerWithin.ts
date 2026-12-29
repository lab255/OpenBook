/** Asks something that has to answer within `ms`. After that the request is ended, and
 *  this fails with a `TimeoutError`. */
export async function answerWithin<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), ms);
  try {
    return await ask(limit.signal);
  } catch (error) {
    throw limit.signal.aborted ? new DOMException(`No answer within ${ms / 1000} s`, 'TimeoutError') : error;
  } finally {
    clearTimeout(timer);
  }
}
