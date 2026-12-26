// Read-only plan shared by the local dry run and the gated maintenance workflow.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const base = '31684ef611b4024f5b947913900e12e3877a2ba0'; // v3.31.0
const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();
git('merge-base', '--is-ancestor', base, 'HEAD');
const config = 'packages/app/src-tauri/tauri.conf.json';
const app = JSON.parse(readFileSync('packages/app/package.json', 'utf8'));
const tauri = JSON.parse(readFileSync(config, 'utf8'));
assert.equal(app.version, '3.32.0');
assert.equal(tauri.version, '../package.json');
assert.equal(tauri.identifier, 'dev.book.open');
assert.equal(tauri.bundle.createUpdaterArtifacts, true);
assert.deepEqual(tauri.plugins.updater, JSON.parse(git('show', base + ':' + config)).plugins.updater);
assert.equal(git('tag', '--list', 'v' + app.version), '', 'Release tag already exists');
console.log(`Desktop only v${app.version} (${tauri.identifier}), pinned v3.31.0 updater`);
console.log('macOS arm64 + Intel, Linux x64, Windows x64. make_latest=false. No npm or main push.');
