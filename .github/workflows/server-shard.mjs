// Run from packages/server. Timings from main 51300166076 and access 51300166124.
// Allow for slow runners using both PR samples (51332566848 and 51335481120).
import {execFileSync} from 'node:child_process';
import {existsSync, globSync, readFileSync} from 'node:fs';

const normal = {
  mirror: [
    'mirror.conformance', 'mirrorReachability.conformance', 'mirrorDrain.conformance',
    'mirrorReader', 'mirrorRuntime',
    'mirrorBudget.conformance', 'mirrorRetry.conformance', 'mirrorCollab.conformance',
    'trashSparse', 'trashSmallOperation', 'trashBulk',
  ],
  collaboration: [
    'collabDeadlock.conformance', 'collabPersist.conformance',
    'trashDominated', 'autoExpiry', 'migrations', 'sharedLibrary',
  ],
  parity: ['projectionParity'], // 228s
  scale: ['trashBatchIdentity'],
  revisions: [
    'pageRevision', 'pageRevision.review', 'pageRevision.round2', 'pageRevision.round3',
    'pageRevision.round4', 'pageRevision.round7', 'revisionBaseline', 'pageRestoreLineage',
    'pageContent', 'pageJsonShapes', 'revisionWatermarks', 'oldPageConversion', 'olderText',
  ],
  writes: [
    'collabPersist.review', 'writeLedger.conformance', 'writeTree.conformance', 'moveCycle',
    'writeHttp.conformance', 'writePathHarness.conformance',
    'trashedPageWrites', 'trashedPageRace', 'trashedPageBoundaries', 'trashedAncestors',
    'trashLifecycle', 'trashImportScale', 'trashContainmentCycle', 'trashCleanupLog',
    'trashedRouteSweep', 'databaseFormUploads',
  ],
  shapes: [
    'blockProjection.conformance', 'blockIdentity.conformance', 'blockSequences.conformance',
    'projectionPersistence', 'projectionRefresh',
    'startFailure', 'folderCopy', // Unrelated, but this is the lightest group.
  ],
  // Also covers the two access suites previously repeated in VER-1.
  routes: ['accessReorder.conformance', 'accessRoutes.conformance',
    'accessInventory.conformance', 'accessTrash.conformance', 'accessSummary'],
  agents: ['agentProof', 'portKey', 'networkView',
    'agentRowVisibility', 'suggestionTargets', 'sentAgain', 'createDatabaseWithPage',
    'managedPages', 'ledgerStoredIds', 'rowLinks', 'proposals', 'proposalTools',
    'agentWriteGate', 'accessAgentInventory.conformance', 'accessAgentMutations.conformance',
    'trashedAgentClosure', 'accessStreamCost.conformance', 'accessEnumeration.conformance',
    'accessMirrors.conformance', 'accessRevocation.conformance', 'formAccess.conformance',
    'ai/resultBudget'],
  // Who may open and change which pages, and how they are shared.
  pages: [
    'sharing', 'forwardedAccess', 'olderTextAccess', 'lanUiGuestPosture',
    'publicPageAudience', 'pageAccess', 'pageAccessRules', 'pagesUnder', 'pagesUnderRandom',
    'stillAllowed', 'visitorAccess',
  ],
  // Who belongs to the library, and what each of them may do.
  people: [
    'enforcement', 'listedEnforcement', 'authorize', 'formAccess', 'multiUserClient',
    'invites', 'rosterSync', 'rosterMutationGate', 'ownerClaim',
    'identityLifecycle', 'identityInAddress',
  ],
  // Who is asking: owners, keys, identities and requests from other origins or hosts.
  callers: [
    'programs', 'devices', 'doorMark', 'localOwnerHatch', 'ownerSettingsGate', 'forwardedClaim', 'webAddressSignIn', 'multiUser', 'gating',
    'mcpHttp', 'mcpRoutes', 'originHardening', 'hostGuard', 'forwarding', 'lanUi',
    'auth', 'identity', 'revocation', 'defaultIssuer', 'instanceId', 'libraryName', 'authors',
    'clientRedirects', 'clientRefusals', 'noRequireAudienceCli',
  ],
  // What lets somebody in: agent keys, sign-in through another service, invitations, AI.
  credentials: ['aiGating', 'searchVisiblePages', 'remoteMcp', 'ableOidc', 'signInServices', 'ownerChange', 'agentTokens', 'agentWebPages', 'invitationNotice'],
};
// Round 3, round 7 and lineage read LARGE through testUtils. Round 4 and
// revisionBaseline never read it and are already covered by revisions.
const large = {
  flood: ['pageRevision.round7'], // 237s
  shapes: ['pageJsonShapes'], // 204s
  writes: ['pageRevision', 'pageRevision.review', 'pageContent', 'pageRevision.round3', 'pageRestoreLineage'],
};
const pg = globSync('src/**/*.pg.ts').sort();
const races = ['src/trashedPageRace.pg.ts']; // 249s
const revision = ['src/pageRevision.pg.ts']; // 143s
const postgres = {races, revision, other: pg.filter(file => ![...races, ...revision].includes(file))};

const [group, mode = 'run'] = process.argv.slice(2);
const files = names => names.map(name => `src/${name}.test.ts`);
function run(paths, args = [], env = {}) {
  if (!paths.length) throw new Error('Empty shard');
  for (const path of paths) if (!existsSync(path)) throw new Error(`Missing ${path}`);
  const list = args.includes('-t') ? ['list'] : ['list', '--filesOnly'];
  execFileSync('node_modules/.bin/vitest', [
    ...(mode === 'list' ? list : ['run']), ...args, ...paths,
  ], {stdio: 'inherit', env: {...process.env, ...env}});
}
// Existing nightly-only suites keep their scope. Require a deliberate assignment
// for every new server test, including a split of an existing slow file.
if (group === 'scale') {
  const baseline = '0ea63c074b5b9ba3b10e88ee52b7a41d898ecd67';
  const known = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', baseline, 'src'],
    {encoding: 'utf8'}).split('\n'));
  const workflows = ['ci', 'access-conformance'].map(name =>
    readFileSync(`../../.github/workflows/${name}.yml`, 'utf8')).join('\n');
  const groups = [...workflows.matchAll(/group: \[([^\]]+)\]/g)].flatMap(m => m[1].split(/,\s*/));
  for (const match of workflows.matchAll(/server-shard\.mjs (\w+)$/gm)) groups.push(match[1]);
  for (const key of new Set([...Object.keys(normal), ...Object.keys(large), ...Object.keys(postgres)])) {
    if (!groups.includes(key)) throw new Error(`Missing server group: ${key}`);
  }
  const assigned = new Set(files(Object.values(normal).flat()));
  for (const path of globSync('src/**/*.test.ts')) {
    if (!known.has(path) && !assigned.has(path) && !workflows.includes(path)) {
      throw new Error(`Assign new server suite ${path} in server-shard.mjs or a gating workflow`);
    }
  }
}
if (Object.hasOwn(postgres, group)) {
  run(postgres[group], ['--config', 'vitest.pg.config.ts']);
} else {
  if (!Object.hasOwn(normal, group) && !Object.hasOwn(large, group)) throw new Error(group);
  if (normal[group]) run(files(normal[group]));
  // Each row count / database mix owns its PGlite fixture. Keep all operations
  // together. Both 10k suites cost 96s total. New cases fall into the complement.
  if (group === 'routes' || group === 'scale') {
    const tenThousand = '10000 rows,';
    const pattern = group === 'routes' ? `^${tenThousand}` : `^(?!${tenThousand})`;
    run(files(['trashScale']), ['-t', pattern]);
  }
  if (large[group]) run(files(large[group]), [], {OPENBOOK_VERIFY_LARGE: '1'});
}
