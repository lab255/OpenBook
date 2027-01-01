/**
 * An answer that breaks off once `allowed` says no, so that it can't pass for a complete one.
 * Where it comes from hears that nobody is listening any more. Nothing runs until somebody
 * reads. Read by hand, because Bun's `pipeTo` doesn't stop for its signal while it waits for more.
 */
export function whileAllowed(body: ReadableStream<Uint8Array>, allowed: () => Promise<boolean>, everyMs: number): ReadableStream<Uint8Array> {
  const from = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const stop = (): void => {
    over = true;
    clearTimeout(timer);
  };
  const wait = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    timer = setTimeout(() => {
      void allowed().catch(() => false).then((still) => {
        if (over) return;
        if (still) return wait(controller);
        stop();
        const why = new Error('the device may no longer connect');
        controller.error(why);
        void from.cancel(why).catch(() => undefined);
      });
    }, everyMs);
    timer.unref?.();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (timer === undefined) wait(controller);
      try {
        const {done, value} = await from.read();
        if (over) return;
        if (!done) return controller.enqueue(value);
        stop();
        controller.close();
      } catch (err) {
        if (over) return;
        stop();
        throw err;
      }
    },
    cancel(why) {
      stop();
      return from.cancel(why);
    },
  }, {highWaterMark: 0});
}
