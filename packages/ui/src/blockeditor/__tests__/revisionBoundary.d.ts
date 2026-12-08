/** Test-only alias, resolved by vitest.config.ts; never a production import. */
declare module '@openbook/revision-test' {
  export function materializePageSeed(id:string, data:import('@book.dev/sdk').PageSnapshot, contentEpoch?:number):Promise<import('@book.dev/sdk').PageSnapshot>;
  export function mergePageContent(prior: import('@book.dev/sdk').StoredPage, incoming: import('@book.dev/sdk').PageSnapshot, replace?: boolean): import('@book.dev/sdk').PageSnapshot;
  export function revisionTestStore(): Promise<{
    upsertPage(input: import('@book.dev/sdk').PageInput): Promise<import('@book.dev/sdk').StoredPage>;
    getPage(id: string): Promise<import('@book.dev/sdk').StoredPage | null>;
    readFresh(id: string): Promise<import('@book.dev/sdk').StoredPage | null>;
    close(): Promise<void>;
  }>;
}
