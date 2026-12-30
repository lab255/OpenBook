/** The ledger's own calls find an entry by any spelling of its id, as the database does.
 *  What they then do is the same for all of them: the entry's postings, the account's
 *  balance and its open reconciliation are looked up by the id that is stored. */
import {randomUUID} from 'node:crypto';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {LedgerError} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {storedId} from './managedPages';
import {PageStore} from './store';

const bare = (id: string) => id.replace(/-/g, '');
const spellings: [string, (id: string) => string][] = [
  ['as stored', (id) => id],
  ['in capitals', (id) => id.toUpperCase()],
  ['without hyphens', bare],
  ['in braces', (id) => `{${id}}`],
];

let store: PageStore;
let cash: string;
let income: string;
let equity: string;
/** What a call answers when it is refused. */
const refusal = (call: Promise<unknown>): Promise<string> =>
  call.then(() => 'done', (error) => (error instanceof LedgerError ? error.code : String(error)));
const draft = (amountMinor: number, other = -amountMinor) => store.ledger.createDraft({date: '2026-08-01', description: 'Sale',
  postings: [{accountId: cash, amountMinor}, {accountId: income, amountMinor: other}]});
const reconcile = (accountId: string, statementBalanceMinor = 100) =>
  store.ledger.startReconciliation({accountId, statementDate: '2026-08-31', statementBalanceMinor});
/** The cash posting of an entry. */
const cashOf = (entry: {postings: {id: string; accountId: string}[]}) => entry.postings.find((p) => p.accountId === cash)!.id;

beforeEach(async () => {
  store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  await store.ledger.ensureSetup();
  cash = (await store.ledger.createAccount({name: 'Assets:Cash', type: 'asset'})).id;
  income = (await store.ledger.createAccount({name: 'Revenue', type: 'revenue'})).id;
  equity = (await store.ledger.createAccount({name: 'Equity:Kept', type: 'equity'})).id;
}, 60_000);
afterEach(async () => {
  // Whatever was asked, the books agree with their log, and the log names things by their stored id.
  expect((await store.verifyLedger()).findings).toEqual([]);
  const named = (await store.ledger.exportAuditStream()).flatMap((event) => event.entityIds);
  expect(named).toEqual(named.map(storedId));
  await store.close();
});

describe.each(spellings)('an id %s', (_, spell) => {
  it('is stored as it is in the ledger', async () => {
    const entry = await store.ledger.createDraft({date: '2026-08-01', description: 'Sale',
      postings: [{accountId: spell(cash), amountMinor: 100}, {accountId: spell(income), amountMinor: -100}]});
    expect(entry.postings.map((p) => p.accountId)).toEqual([cash, income]);
    expect((await store.ledger.post(entry.id)).state).toBe('posted');
  });

  it('reads an entry with its postings, and an account with its balance', async () => {
    const entry = await store.ledger.post((await draft(100)).id);
    expect(await store.ledger.getTransaction(spell(entry.id))).toEqual(entry);
    expect(await store.ledger.accountPostedBalance(spell(cash))).toBe(100);
    expect((await store.ledger.getAccount(spell(cash)))?.id).toBe(cash);
    expect((await store.ledger.getPosting(spell(cashOf(entry))))?.id).toBe(cashOf(entry));
  });

  it('keeps an account open while it holds money', async () => {
    await store.ledger.post((await draft(100)).id);
    expect(await refusal(store.ledger.updateAccount(spell(cash), {status: 'closed'}))).toBe('nonzero-balance');
    expect((await store.ledger.getAccount(cash))?.status).toBe('open');
  });

  it('replaces the postings of a draft, and posts what it then says', async () => {
    const {id} = await draft(700, -300);
    const corrected = await store.ledger.updateDraft(spell(id), {postings: [{accountId: spell(cash), amountMinor: 300}, {accountId: spell(income), amountMinor: -300}]});
    expect(corrected.postings.map((p) => p.amountMinor)).toEqual([300, -300]);
    expect((await store.ledger.post(spell(id))).postings.map((p) => p.amountMinor)).toEqual([300, -300]);
    expect(await store.ledger.accountPostedBalance(cash)).toBe(300);
  });

  it('refuses to post a draft that doesn\'t balance', async () => {
    const {id} = await draft(700, -300);
    expect(await refusal(store.ledger.post(spell(id)))).toBe('unbalanced');
    await store.ledger.deleteDraft(id);
  });

  it('deletes a draft with its postings', async () => {
    const {id, postings} = await draft(100);
    expect(await store.ledger.deleteDraft(spell(id))).toBe(true);
    for (const posting of postings) expect(await store.ledger.getPosting(posting.id)).toBeNull();
  });

  it('reverses an entry', async () => {
    const {id} = await store.ledger.post((await draft(100)).id);
    expect((await store.ledger.reverse(spell(id))).postings.map((p) => p.amountMinor)).toEqual([-100, 100]);
    expect(await store.ledger.accountPostedBalance(cash)).toBe(0);
  });

  it('starts one reconciliation at a time on an account, and lists it', async () => {
    const {id, accountId} = await reconcile(spell(cash));
    expect(accountId).toBe(cash);
    expect(await refusal(reconcile(spell(cash)))).toBe('reconciliation-exists');
    expect((await store.ledger.listReconciliations({accountId: spell(cash)})).map((r) => r.id)).toEqual([id]);
    expect(await store.ledger.listReconciliations({accountId: spell(income)})).toEqual([]);
  });

  it('takes a reconciliation from its postings to finished and back', async () => {
    const entry = await store.ledger.post((await draft(100)).id);
    const posting = cashOf(entry);
    const {id} = await reconcile(cash, 50);
    const other = (await reconcile(income)).id;
    expect((await store.ledger.setReconciliationPostingCleared(spell(id), spell(posting), 'cleared')).clearedBalanceMinor).toBe(100);
    expect((await store.ledger.amendReconciliation(spell(id), {statementBalanceMinor: 100})).differenceMinor).toBe(0);
    expect((await store.ledger.getReconciliation(spell(id)))?.differenceMinor).toBe(0);
    expect((await store.ledger.finishReconciliation(spell(id))).reconciliation.status).toBe('finished');
    expect(await store.ledger.getPosting(posting)).toMatchObject({cleared: 'reconciled', reconciliationId: id});
    expect(await refusal(store.ledger.setPostingCleared(spell(posting), 'pending'))).not.toBe('done');
    expect((await store.ledger.reopenReconciliation(spell(id))).reconciliation.status).toBe('open');
    expect(await store.ledger.getPosting(posting)).toMatchObject({cleared: 'cleared', reconciliationId: null});
    expect((await store.ledger.setPostingCleared(spell(posting), 'pending')).cleared).toBe('pending');
    expect((await store.ledger.abandonReconciliation(spell(other))).id).toBe(other);
  });

  it('closes a period into an account, and reopens it', async () => {
    await store.ledger.post((await draft(100)).id);
    const {period, closingEntry} = await store.ledger.closePeriod({start: '2026-08-01', end: '2026-08-31', retainedEarningsAccountId: spell(equity)});
    expect(closingEntry?.postings.map((p) => [p.accountId, p.amountMinor])).toEqual([[income, 100], [equity, -100]]);
    expect((await store.ledger.reopenPeriod(spell(period.id))).period.status).toBe('reopened');
    expect(await store.ledger.accountPostedBalance(equity)).toBe(0);
  });

  it('that isn\'t in the ledger is not found', async () => {
    const id = spell(randomUUID());
    expect(await store.ledger.getTransaction(id)).toBeNull();
    expect(await refusal(store.ledger.post(id))).toBe('not-found');
    expect(await refusal(store.ledger.reopenPeriod(id))).toBe('not-found');
  });
});
