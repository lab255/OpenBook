/** Collects every grant in the library for Settings → Access. */

import {randomUUID} from 'node:crypto';
import type {AccessForm, AccessSummary} from '@book.dev/sdk';
import {isAgentApiEnabled, isAgentRemoteEnabled} from './agentTokens';
import {currentDatabaseFormView, findFormInPage, formIdsInPage} from './formAccess';
import type {PageStore} from './store';

/** Published forms, judged by the same lookups that admit a submission. */
async function publishedForms(store: PageStore): Promise<AccessForm[]> {
  const forms: AccessForm[] = [];
  const [hosts, isManaged] = await Promise.all([store.listFormHosts(), store.managedDatabases()]);
  for (const {page, data, database, publishedViewIds} of hosts) {
    if (isManaged(database.id)) continue;
    for (const id of publishedViewIds) {
      const view = currentDatabaseFormView(database, id);
      if (view) forms.push({id, page, kind: 'database', accepting: view.formConfig?.acceptingResponses === true});
    }
    for (const id of formIdsInPage({data})) {
      const form = findFormInPage({data}, id);
      if (form?.enabled && form.databaseId === database.id) forms.push({id, page, kind: 'page', accepting: true});
    }
  }
  return forms;
}

/** The store counts from the start of the server. */
const STARTED = randomUUID();

export async function accessSummary(store: PageStore): Promise<AccessSummary> {
  const version = store.accessGeneration();
  const [library, forms, enabled, remote, config, directPages, tokens] = await Promise.all([
    store.libraryAccess(),
    publishedForms(store),
    isAgentApiEnabled(store),
    isAgentRemoteEnabled(store),
    store.getInstanceConfig(),
    store.listDirectEditPages(),
    store.listAgentTokens(),
  ]);
  const now = Date.now();
  const working = tokens.filter((t) => !t.revoked && (t.expiresAt === null || Date.parse(t.expiresAt) > now));
  return {
    ...library,
    ...(store.accessGeneration() === version && {accessVersion: `${STARTED}:${version}`}),
    forms,
    agents: {enabled, remote, edits: config.agentEdits ?? 'suggest', directPages, tokens: working},
  };
}
