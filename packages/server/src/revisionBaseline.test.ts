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
