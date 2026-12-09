import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../..',import.meta.url));
const override=process.env.OPENBOOK_PROJECTION_MAIN;
const base=override?execFileSync('git',['rev-parse',override],{cwd:root,encoding:'utf8'}).trim():'a99c1acbf0a8d1f6a4031e47410494e11d35c210';
const sources=override?[['packages/ui/src/blockeditor/projectionBaseline.gen.ts','packages/ui/src/blockeditor/model.ts'],['packages/server/src/projectionBaseline.gen.ts','packages/server/src/collabPersist.ts']]:[];
try {
  for(const [target,source] of sources)writeFileSync(`${root}/${target}`,execFileSync('git',['show',`${base}:${source}`],{cwd:root}));
  const run=spawnSync('pnpm',['--filter','@book.dev/server','exec','vitest','run','src/projectionParity.test.ts'],{cwd:root,env:{...process.env,OPENBOOK_PROJECTION_BASELINE:override?'1':'0'},encoding:'utf8',maxBuffer:32*1024*1024});
  process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
  const line=run.stdout?.split('\n').find(s=>s.startsWith('PROJECTION_PARITY '));
  const report=`${root}/docs/verification/projection-parity.json`;
  if(line)writeFileSync(report,JSON.stringify({...JSON.parse(readFileSync(report,'utf8')),baseline:base,...JSON.parse(line.slice('PROJECTION_PARITY '.length))},null,2)+'\n');
  if (!line && run.status === 0) throw new Error('Projection corpus did not emit its result');
  process.exitCode=run.status??1;
} finally {for(const [target] of sources)try{unlinkSync(`${root}/${target}`);}catch{/* already removed */}}
