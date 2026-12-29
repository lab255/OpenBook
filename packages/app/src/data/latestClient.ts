import type {DataClient} from '@book.dev/sdk';

/**
 * Builds the window's data client, again each time the library changes, and hands on only
 * the newest. Building one can take a while, so an earlier build may finish after a later
 * one; its client belongs to a library the window has already left, and is discarded.
 */
export function latestClient(
  create: () => Promise<DataClient>,
  use: (client: DataClient) => void,
): {build: () => void; stop: () => void} {
  let latest = 0;
  let current: DataClient | null = null;
  return {
    build: () => {
      const mine = ++latest;
      void create().then((client) => {
        if (mine !== latest) {
          client.dispose?.();
          return;
        }
        current?.dispose?.();
        current = client;
        use(client);
      });
    },
    stop: () => {
      latest += 1;
      current?.dispose?.();
      current = null;
    },
  };
}
