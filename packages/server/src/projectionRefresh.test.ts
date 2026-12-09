import {expect,test,vi} from 'vitest';
import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import {largeProjectionPage,refreshPair,canonical,clone,pairKinds} from './testUtils/projectionRefreshCorpus';
import {refreshProjection as ungated} from './testUtils/ungatedProjectionRefresh';
import {refreshProjection} from './projectionRefresh';
import {encodeServerBlockDoc} from './collabPersist';

vi.mock('yjs',async importOriginal=>{const actual=await importOriginal<typeof import('yjs')>();return {...actual,applyUpdate:vi.fn(actual.applyUpdate)};});

test('already-correct 5000-block table page performs zero binary decodes on every refresh',()=>{
  const doc=largeProjectionPage(),data={editor:'blocks',blockdoc:encodeServerBlockDoc(doc)} as unknown as PageSnapshot;
  const decode=vi.mocked(Y.applyUpdate);decode.mockClear();
  try {for(let i=0;i<3;i++)expect(refreshProjection(data)).toBe(data);expect(decode).not.toHaveBeenCalled();}
  finally {decode.mockClear();doc.destroy();}
});


test('3000 stored JSON/binary pairs exactly match the ungated 21ccd2c5 refresh',()=>{
  const counts:Record<string,{pairs:number;rewrites:number}>={};let rewrites=0;
  for(let seed=1;seed<=3000;seed++) {
    const {data,kind}=refreshPair(seed),before=canonical(data),expected=ungated(data);
    const decodes=vi.mocked(Y.applyUpdate).mock.calls.length,actual=refreshProjection(data);
    if(kind==='correct')expect(vi.mocked(Y.applyUpdate).mock.calls.length,`${seed}: canonical page decodes`).toBe(decodes);
    expect(actual!==data,`${seed}/${kind}: rewrite decision`).toBe(expected!==data);
    expect(canonical(actual),`${seed}/${kind}: result`).toBe(canonical(expected));
    expect(canonical(data),`${seed}/${kind}: pure input`).toBe(before);
    if(actual!==data) {
      rewrites++;
      const persisted=clone(actual);
      expect(refreshProjection(persisted),`${seed}/${kind}: once only`).toBe(persisted);
      expect(actual.blockdoc).toMatchObject({update:(data.blockdoc as {update:string}).update});
    }
    const entry=counts[kind]??={pairs:0,rewrites:0};entry.pairs++;if(actual!==data)entry.rewrites++;
    // Release spy references to destroyed fixture/oracle docs between seeds.
    vi.mocked(Y.applyUpdate).mockClear();
  }
  expect(Object.keys(counts).sort()).toEqual([...new Set(pairKinds)].sort());
  expect(rewrites).toBeGreaterThan(0);
  process.stdout.write(`PROJECTION_REFRESH_DIFFERENTIAL ${JSON.stringify({pairs:3000,rewrites,missed:0,unsafe:0,counts})}\n`);
},120000);
