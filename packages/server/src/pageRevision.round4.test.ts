import {PgliteDb} from './db';
import {PageStore} from './store';
import {registerRound4Tests} from './testUtils/pageRevisionRound4';
registerRound4Tests(async()=>{const db=await PgliteDb.create('memory://');await new PageStore(db).migrate();return {db,destroy:()=>db.close()};});
