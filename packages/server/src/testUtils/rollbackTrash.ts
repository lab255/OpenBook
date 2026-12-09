import {execFileSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {expect} from 'vitest';
import {emptyPageSnapshot, TrashOperationBlockedError} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {dependentChildren} from '../pageDependencies';
import {moveMainRef} from './moveCycle';

/** Execute the actual pinned main lifecycle methods, not a hand-written SQL
 * imitation. Unchanged helpers are inherited; all membership and stamp writes
 * come from the extracted main source. */
function mainLifecycleStore(): typeof PageStore {
  const source = execFileSync('git', ['show', `${moveMainRef}:packages/server/src/store.ts`], {encoding: 'utf8'});
  const ast = ts.createSourceFile('main-store.ts', source, ts.ScriptTarget.ES2022, true);
  const declaration = ast.statements.find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'PageStore')!;
  const names = ['deletePage', 'restorePage', 'dependencyIdsTx', 'lockDependenciesTx', 'trashPagesTx'];
  const methods = declaration.members.filter(node => ts.isMethodDeclaration(node) && node.name && names.includes(node.name.getText(ast)));
  expect(methods).toHaveLength(names.length);
  const code = ts.transpileModule(`class RollbackStore extends PageStore {${methods.map(node => node.getText(ast)).join('\n')}}`,
    {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return runInNewContext(`${code}\nRollbackStore`, {PageStore, dependentChildren, TrashOperationBlockedError}) as typeof PageStore;
}

export async function rollbackTrash(db: Db, database: boolean): Promise<void> {
  const head = new PageStore(db), MainStore = mainLifecycleStore(), main = new MainStore(db);
  const parent = await head.upsertPage({data: emptyPageSnapshot()});
  const child = database ? await head.createRow((await head.createDatabase({pageId: parent.id})).id)
    : await head.upsertPage({parentId: parent.id, data: emptyPageSnapshot()});
  await head.deletePage(parent.id);
  const original = await db.query<{trash_batch_id: string}>('SELECT trash_batch_id FROM pages WHERE id = ANY($1)', [[parent.id, child.id]]);
  expect(new Set(original.map(row => row.trash_batch_id)).size).toBe(1);
  await main.restorePage(parent.id);
  expect(await db.query('SELECT trash_batch_id FROM pages WHERE id = ANY($1)', [[parent.id, child.id]])).toEqual(original);
  await main.deletePage(child.id);
  await new Promise(resolve => setTimeout(resolve, 24));
  await main.deletePage(parent.id);
  const stamps = await db.query<{stamp: string}>('SELECT deleted_at::text AS stamp FROM pages WHERE id = ANY($1)', [[parent.id, child.id]]);
  expect(new Set(stamps.map(row => row.stamp)).size).toBe(2);
  // Old code leaves the stale UUID behind on both independent operations.
  expect(await db.query('SELECT trash_batch_id FROM pages WHERE id = ANY($1)', [[parent.id, child.id]])).toEqual(original);
  await new PageStore(db).restorePage(parent.id);
  expect(await new PageStore(db).getPage(parent.id)).not.toBeNull();
  expect(await new PageStore(db).getPage(child.id)).toBeNull();
  expect((await db.query<{trash_batch_id: unknown}>('SELECT trash_batch_id FROM pages WHERE id = $1', [parent.id]))[0].trash_batch_id).toBeNull();
}
