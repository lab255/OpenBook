/** Test-only UI → real persistence boundary, not part of any shipped entrypoint. */
import {PgliteDb} from '../db';
import {PageStore} from '../store';
export {mergePageContent} from '../pageContent';
export async function revisionTestStore() {
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db); await store.migrate();
  return {
    upsertPage: store.upsertPage.bind(store),
    getPage: store.getPage.bind(store),
    readFresh: (id: string) => new PageStore(db).getPage(id),
    close: () => db.close(),
  };
}

export {materializePageSeed} from '../pageSeed';

export {PgliteDb, PageStore};

export function reportRevisionProbe(value:unknown):void {process.stdout.write(JSON.stringify(value)+'\n');}
