import {randomUUID} from 'node:crypto';
import {expect} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {runConcurrently} from './concurrency';
export async function importTrashRace(db:Db,other:Db,kind:'page'|'database',trashFirst:boolean):Promise<void>{
  const store=new PageStore(db),writer=new PageStore(other);
  const host=await store.upsertPage({data:emptyPageSnapshot()});
  const template=await store.upsertPage({data:emptyPageSnapshot()});
  const database=await store.createDatabase({pageId:template.id});
  const id=randomUUID();let imported=false;const faults:unknown[]=[];
  const trash=async()=>{expect(await store.deletePage(host.id)).toBe(true);};
  const write=async()=>{
    try{
      await writer.importBundle(kind==='page'?{mode:'overwrite',pages:[{...template,id,parentId:host.id}],databases:[]}
        :{mode:'copy',pages:[],databases:[{...database,pageId:host.id}]});
      imported=true;
    }catch(error){expect((error as {code?:string}).code).toBe('page-trashed');}
  };
  await runConcurrently(trashFirst?[trash,write]:[write,trash],faults);expect(faults).toEqual([]);
  if(kind==='page'){
    const persisted=await db.query<{deleted_at:unknown}>('SELECT deleted_at FROM pages WHERE id=$1',[id]);
    expect(persisted.length).toBe(imported?1:0);if(imported)expect(persisted[0].deleted_at).not.toBeNull();
    expect(await new PageStore(db).getPage(id)).toBeNull();
  }else expect((await db.query('SELECT id FROM databases WHERE page_id=$1',[host.id])).length).toBe(imported?1:0);
  expect(await new PageStore(db).getPage(host.id)).toBeNull();
}
