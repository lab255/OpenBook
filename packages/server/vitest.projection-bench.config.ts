import {execFileSync} from 'node:child_process';
import {defineConfig,mergeConfig} from 'vitest/config';
import config from './vitest.config';

/** Exact historical sources side by side in one process. Preserve their own
 * store -> projection imports; everything else is unchanged by this PR. */
const merged=mergeConfig(config,defineConfig({
  plugins:[{name:'historical-projection-write-path',enforce:'pre',transform(_code,id){
    const match=id.match(/\/server\/src\/(store|collabPersist|projectionRefresh)\.ts\?refresh-bench-(main|21)$/);
    if(!match)return;
    const revision=match[2]==='21'?'21ccd2c5':process.env.OPENBOOK_REFRESH_MAIN??'a99c1acb';
    let code=execFileSync('git',['show',`${revision}:packages/server/src/${match[1]}.ts`],{encoding:'utf8'});
    if(match[1]==='store')code=match[2]==='main'
      ?code.replace("from './collabPersist'","from './collabPersist.ts?refresh-bench-main'")
      :code.replace("from './projectionRefresh'","from './projectionRefresh.ts?refresh-bench-21'");
    return {code:code+`\nexport const projectionBenchmarkRevision = ${JSON.stringify(revision)};`,map:null};
  }}],
  test:{testTimeout:120000},
}));
// mergeConfig concatenates include arrays; never run the whole server suite.
export default {...merged,test:{...merged.test,include:['src/projectionRefresh.diagnostic.ts']}};
