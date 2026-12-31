/** Shared deadline for best-effort pre-trash persistence. Never keeps navigation waiting indefinitely. */
export const SAVE_FLUSH_TIMEOUT_MS = 2000;
/** A save that has had no answer for so long counts as one that may not arrive. */
export const ANSWER_EXPECTED_MS = 2000;
export const TRASH_PROBE_MS = 60000;
export async function waitForSave(work: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<boolean>(resolve => {timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));}),
    ]);
  } finally {if (timer) clearTimeout(timer);}
}
