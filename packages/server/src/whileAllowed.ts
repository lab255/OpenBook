/**
 * An answer that breaks off once `allowed` says no, so that it can't pass for a complete one.
 * Where it comes from hears that nobody is listening any more. Read by hand, because Bun's
 * `pipeTo` doesn't stop for its signal while it waits for more.
 */
export function whileAllowed(body: ReadableStream<Uint8Array>, allowed: () => Promise<boolean>, everyMs: number): ReadableStream<Uint8Array> {
  const from = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const stop = (): void => {
    over = true;
    clearTimeout(timer);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const wait = (): void => {
        timer = setTimeout(() => {
          void allowed().catch(() => false).then((still) => {
            if (over) return;
            if (still) return wait();
            stop();
            const why = new Error('the device may no longer connect');
            controller.error(why);
            void from.cancel(why).catch(() => undefined);
          });
        }, everyMs);
        timer.unref?.();
      };
      wait();
    },
    async pull(controller) {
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
  });
}
