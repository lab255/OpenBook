import {PgliteDb} from './db';
import {registerRound2RevisionTests} from './testUtils/pageRevisionRound2';
registerRound2RevisionTests(async()=>{const db=await PgliteDb.create('memory://');return {db,actors:[db,db],destroy:()=>db.close()};});
