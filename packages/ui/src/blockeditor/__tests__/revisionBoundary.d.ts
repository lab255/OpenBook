/** Test-only alias, resolved by vitest.config.ts; never a production import. */
declare module '@openbook/revision-test' {
  export function reportRevisionProbe(value:unknown):void;
  export class PgliteDb {
    static create(path:string):Promise<PgliteDb>;
    query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<T[]>;
    close():Promise<void>;
  }
  export class PageStore {
    renamePage(id:string, name:string|null): Promise<import('@book.dev/sdk').StoredPage|null>;
    constructor(db:PgliteDb);
    migrate():Promise<void>;
    upsertPage(input:import('@book.dev/sdk').PageInput,author?:undefined,options?:{captureMode:'force';restore?:boolean}):Promise<import('@book.dev/sdk').StoredPage>;
    getPage(id:string):Promise<import('@book.dev/sdk').StoredPage|null>;
    importBookPage(input:import('@book.dev/sdk').PageInput,stamp:string):Promise<{page:import('@book.dev/sdk').StoredPage}>;
  }

  export function materializePageSeed(id:string, data:import('@book.dev/sdk').PageSnapshot, contentEpoch?:number):Promise<import('@book.dev/sdk').PageSnapshot>;
  export function mergePageContent(prior: import('@book.dev/sdk').StoredPage, incoming: import('@book.dev/sdk').PageSnapshot, replace?: boolean): import('@book.dev/sdk').PageSnapshot;
  export function revisionTestStore(): Promise<{
    upsertPage(input: import('@book.dev/sdk').PageInput): Promise<import('@book.dev/sdk').StoredPage>;
    getPage(id: string): Promise<import('@book.dev/sdk').StoredPage | null>;
    readFresh(id: string): Promise<import('@book.dev/sdk').StoredPage | null>;
    close(): Promise<void>;
  }>;
}

declare module 'virtual:revision-main-store' {
  export const PageStore:typeof import('@openbook/revision-test').PageStore;
}
declare module 'virtual:revision-main-ui-ConnectedPageDocument' {
  const Component:import('react').ComponentType<{pageId:string}>;
  export default Component;
}
declare module 'virtual:revision-main-ui-model' { export const replaceText:typeof import('../model').replaceText; }
declare module 'virtual:revision-main-ui-richtext' { export const diffText:typeof import('../richtext').diffText; }
