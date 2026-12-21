import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const script = join(import.meta.dirname, 'generate-able-tokens.mjs');
const generated = ['ableTokens', 'ableHouse'].map(name => join(import.meta.dirname, '../packages/ui/src/lib', name + '.gen.ts'));
const contents = () => generated.map(file => readFileSync(file, 'utf8'));
const [product, reference] = contents();
const revision = product.match(/ at ([0-9a-f]+)\./)[1];

test('reject missing, mislabelled or modified builds before import or writing either palette', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ads-build-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const reject = (path, rev, expected) => {
    const result = spawnSync(process.execPath, [script, path, rev], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /unexpected import/);
    assert.deepEqual(contents(), [product, reference]);
  };
  reject(dir, revision, /Build packages\/design first/);
  const dist = join(dir, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.js'), 'throw new Error("unexpected import")');
  reject(dir, 'deadbee', /Expected approved revision/);
  reject(dir, revision, /Unapproved build/);
  reject(dist, revision, /Unapproved build/);
  writeFileSync(join(dist, 'extra.js'), 'export default 42');
  reject(dist, revision, /Unapproved build/);
});
