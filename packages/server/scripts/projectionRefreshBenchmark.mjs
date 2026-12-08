import {execFileSync,spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../..',import.meta.url));
const main=execFileSync('git',['rev-parse',process.env.OPENBOOK_REFRESH_MAIN??'origin/main'],{cwd:root,encoding:'utf8'}).trim();
const run=spawnSync('pnpm',['--filter','@book.dev/server','exec','vitest','run','--config','vitest.projection-bench.config.ts','src/projectionRefresh.diagnostic.ts'],{cwd:root,env:{...process.env,OPENBOOK_REFRESH_MAIN:main},encoding:'utf8',maxBuffer:16*1024*1024});
process.stdout.write(run.stdout??'');process.stderr.write(run.stderr??'');
process.exitCode=run.status??1;
if(run.status===0) {
  const line=run.stdout.split('\n').find(line=>line.startsWith('PROJECTION_REFRESH_BENCH '));
  if(!line)throw new Error('Missing benchmark output');
  writeFileSync(`${root}/docs/verification/projection-refresh-cost.json`,JSON.stringify({method:'PGlite, real HTTP routes, one shared page/database, rotating main/21ccd2c5/head order each iteration, paragraph edit per sample, median after 6 warmups; no timing gate',main,...JSON.parse(line.slice('PROJECTION_REFRESH_BENCH '.length))},null,2)+'\n');
}
