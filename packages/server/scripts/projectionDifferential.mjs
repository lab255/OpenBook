import {execFileSync,spawnSync} from 'node:child_process';
import {writeFileSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../..',import.meta.url));
const base=execFileSync('git',['rev-parse',process.env.OPENBOOK_PROJECTION_MAIN||'origin/main'],{cwd:root,encoding:'utf8'}).trim();
const sources=[['packages/ui/src/blockeditor/projectionBaseline.gen.ts','packages/ui/src/blockeditor/model.ts'],['packages/server/src/projectionBaseline.gen.ts','packages/server/src/collabPersist.ts']];
try {
  for(const [target,source] of sources)writeFileSync(`${root}/${target}`,execFileSync('git',['show',`${base}:${source}`],{cwd:root}));
  const run=spawnSync('pnpm',['--filter','@book.dev/server','exec','vitest','run','src/projectionParity.test.ts'],{cwd:root,env:{...process.env,OPENBOOK_PROJECTION_BASELINE:'1'},encoding:'utf8',maxBuffer:32*1024*1024});
  process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
  const line=run.stdout?.split('\n').find(s=>s.startsWith('PROJECTION_PARITY '));
  if(line)writeFileSync(`${root}/docs/verification/projection-parity.json`,JSON.stringify({baseline:base,...JSON.parse(line.slice('PROJECTION_PARITY '.length))},null,2)+'\n');
  if (!line && run.status === 0) throw new Error('Projection corpus did not emit its result');
  process.exitCode=run.status??1;
} finally {for(const [target] of sources)try{unlinkSync(`${root}/${target}`);}catch{/* already removed */}}
