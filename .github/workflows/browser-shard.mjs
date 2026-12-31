// Keep stateful files intact. Approximate test seconds from main run 51300166076
// (summed blob durations, including retries). Unprofiled files share the tail.
import {globSync, writeFileSync} from 'node:fs';

const seconds = {
  'database-parity': 141, 'meeting-epic': 88, 'block-editor': 85,
  'shared-gutter-prototype': 75, 'ledger-statements': 59, 'ledger-reports': 45,
  templates: 40, 'ledger-reconcile': 40, 'database-timeline': 39,
  'chrome-fluid-hover': 38, kit: 37, 'command-polish': 34, 'ledger-journal': 34,
  'database-views': 34, 'local-pglite': 33, 'slash-polish': 32, 'card7-captures': 30,
  'ledger-corrections': 29, 'database-view-setup': 28, relations: 28,
  'database-context-menu': 25, 'database-form-publish': 25, onboarding: 24,
  ai: 24, 'save-on-leave': 24, 'update-scheduler': 23,
  'new-page': 100, // in Chromium and WebKit, with the installation of that
  'library-content': 60, // in both as well
};
const weight = file => seconds[file.replace(/\.spec\.ts$/, '')] ?? 8;
const files = globSync('**/*.{spec,test}.?(c|m)[jt]s?(x)', {cwd: 'packages/web/e2e'}).sort();
const shards = Array.from({length: 5}, () => ({files: [], load: 0}));
for (const file of files.sort((a, b) => weight(b) - weight(a))) {
  const shard = shards.reduce((a, b) => a.load <= b.load ? a : b);
  shard.files.push(file);
  shard.load += weight(file);
}
const selected = shards[Number(process.argv[2]) - 1].files;
if (!selected.length) throw new Error('Empty browser shard');
writeFileSync(process.argv[3], selected.join('\n') + '\n');
