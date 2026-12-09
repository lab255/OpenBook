import {PgliteDb} from './db';
import {registerRound7Tests} from './testUtils/pageRevisionRound7';
registerRound7Tests(async()=>{const db=await PgliteDb.create('memory://');return {db,destroy:()=>db.close()};});
