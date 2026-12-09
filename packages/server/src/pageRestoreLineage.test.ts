import {PgliteDb} from './db';
import {PageStore} from './store';
import {registerRestoreLineageTests} from './testUtils/pageRestoreLineage';
registerRestoreLineageTests(async()=>{
  const db=await PgliteDb.create('memory://');await new PageStore(db).migrate();
  return {db,actors:[db,db],destroy:()=>db.close()};
});
