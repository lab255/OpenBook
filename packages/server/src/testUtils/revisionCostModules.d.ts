declare module 'virtual:revision-main-store' { export const PageStore: typeof import('../store').PageStore; }
declare module 'virtual:revision-reviewed-store' { export const PageStore: typeof import('../store').PageStore; }
declare module 'virtual:revision-main-provenance' { const files:Record<string,{path:string;source:string}>;export default files; }

declare module 'virtual:revision-main-collabPersist' { export const ServerAuthoritativePersister: typeof import('../collabPersist').ServerAuthoritativePersister; }
