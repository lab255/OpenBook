import {expect,test} from 'vitest';
import {execFileSync} from 'node:child_process';
import files from 'virtual:revision-main-provenance';
test('M5a main server dependencies and SDK are archived from one pinned tree',()=>{
  expect(Object.keys(files)).toHaveLength(4);
  for(const [path,file] of Object.entries(files)){
    expect(file.path).toContain('openbook-main-parity-');
    expect(file.source).toBe(execFileSync('git',['show',`a99c1acbf0a8d1f6a4031e47410494e11d35c210:${path}`],{encoding:'utf8'}));
  }
});

test('N4 main archive is removed when the plugin closes',()=>{
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {revisionCostPlugin} from './scripts/revisionCostPlugin.mjs';
    import {existsSync} from 'node:fs';
    const plugin=revisionCostPlugin();
    const entry=await plugin.resolveId('virtual:revision-main-store');
    const root=entry.slice(0,entry.indexOf('/packages/server/src/'));
    if(!existsSync(root))throw new Error('archive missing during test');
    await plugin.closeBundle?.();
    if(existsSync(root))throw new Error('archive leaked after close');
    console.log('clean');
  `],{encoding:'utf8'});
  expect(result.trim()).toBe('clean');
});
