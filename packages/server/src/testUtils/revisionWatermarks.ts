import {expect} from 'vitest';
import type {Db} from '../dbCore';
import {PageStore} from '../store';

export async function verifyBulkRevisionWatermarks(db:Db):Promise<void> {
  await new PageStore(db).migrate();
  await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1,100)');
  await db.query('CREATE TABLE watermark_writes (n INT)');
  await db.query('CREATE FUNCTION audit_watermark_write() RETURNS trigger AS $$ BEGIN INSERT INTO watermark_writes VALUES (1); RETURN NULL; END $$ LANGUAGE plpgsql');
  await db.query('CREATE TRIGGER audit_watermark AFTER INSERT OR UPDATE ON page_revision_watermarks FOR EACH ROW EXECUTE FUNCTION audit_watermark_write()');
  await db.query('UPDATE pages SET deleted_at=now(),updated_at=now()');
  await db.query('UPDATE pages SET deleted_at=NULL');
  const [{n}]=await db.query<{n:number}>('SELECT count(*)::int n FROM watermark_writes');
  expect(n).toBe(0);
  const before=await db.query<{id:string;rev:number}>('SELECT id,rev FROM pages ORDER BY id');
  expect(before.every(p=>Number(p.rev)===3)).toBe(true);
  await db.query('UPDATE pages SET rev=999'); // caller-supplied token is not authority
  expect(await db.query('SELECT id,rev FROM pages ORDER BY id')).toEqual(before);
  await db.query('DELETE FROM pages');
  for(const row of before)await db.query('INSERT INTO pages (id) VALUES ($1)',[row.id]);
  const after=await db.query<{id:string;rev:number;content_epoch:number}>('SELECT id,rev,content_epoch FROM pages ORDER BY id');
  expect(after.map(p=>[p.id,Number(p.rev),Number(p.content_epoch)])).toEqual(before.map(p=>[p.id,4,4]));
  const parent=before[0].id,child=before[1].id;
  await expect(db.begin(async tx=>{await tx.query('DELETE FROM pages WHERE id=$1',[parent]);throw new Error('rollback');})).rejects.toThrow('rollback');
  expect(Number((await db.query<{rev:number}>('SELECT rev FROM pages WHERE id=$1',[parent]))[0].rev)).toBe(4);
  expect(Number((await db.query<{rev:number}>('SELECT rev FROM page_revision_watermarks WHERE id=$1',[parent]))[0].rev)).toBe(3);
  await db.query('UPDATE pages SET parent_id=$1 WHERE id=$2',[parent,child]);
  await db.query('DELETE FROM pages WHERE id=$1',[parent]);
  expect(await db.query('SELECT id FROM pages WHERE id=$1',[child])).toEqual([]);
  await db.query('INSERT INTO pages (id) VALUES ($1)',[parent]);
  await db.query('INSERT INTO pages (id,parent_id) VALUES ($1,$2)',[child,parent]);
  expect(Number((await db.query<{rev:number}>('SELECT rev FROM pages WHERE id=$1',[parent]))[0].rev)).toBe(5);
  expect(Number((await db.query<{rev:number}>('SELECT rev FROM pages WHERE id=$1',[child]))[0].rev)).toBe(6);
}
