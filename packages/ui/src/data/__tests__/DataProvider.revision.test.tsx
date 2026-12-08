import {renderHook} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import {emptyPageSnapshot,type DataClient,type StoredPage} from '@book.dev/sdk';
import {DataProvider,usePagePersistence} from '../DataProvider';

it('KNOWN VIOLATION C5-PERSIST-BEFORE-LOAD saving before load has no revision fence',async()=>{
  const data=emptyPageSnapshot();
  const savePage=vi.fn(async()=>({id:'p',data,rev:8} as StoredPage));
  const client={savePage,getPage:vi.fn(async()=>({id:'p',data,rev:7} as StoredPage))} as unknown as DataClient;
  const {result}=renderHook(()=>usePagePersistence('p'),{wrapper:({children})=><DataProvider client={client}>{children}</DataProvider>});
  await result.current.onSave(data);
  expect(savePage).toHaveBeenCalledWith({id:'p',name:null,data,expectedRev:undefined});
  expect(client.getPage).not.toHaveBeenCalled();
});
