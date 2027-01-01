import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  FORM_SUBMISSION_PROPERTY_ID,
  visibleProperties,
  type DatabaseFormSubmissionMarker,
  type DatabaseProperty,
  type DatabaseView,
  type StoredDatabase,
} from '@book.dev/sdk';
import {MeetingPageContext} from '@/blockeditor/meetingPageContext';
import {SCHEMA_SAVE_TIMEOUT_MS} from '../saveDatabaseSchema';
import {anyPageSavePending, pageSaveStatus, setPageSaveStatus} from '@/lib/pageSaveStatus';
import {useDatabase} from '../useDatabase';

const {client} = vi.hoisted(() => ({
  client: {
    getDatabase: vi.fn(),
    listRows: vi.fn(),
    subscribeRows: vi.fn(),
    createRow: vi.fn(),
    getPage: vi.fn(),
    updateDatabase: vi.fn(),
  },
}));

vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/providers', () => ({
  useNavigation: () => ({
    openInSplit: vi.fn(),
    openInNew: vi.fn(),
    setPageHint: vi.fn(),
    primaryPageId: 'page-1',
    activeViewParam: null,
    setActiveViewParam: vi.fn(),
  }),
}));

const source: DatabaseProperty = {id: 'p-source', name: 'Status', type: 'select', options: []};
const tail: DatabaseProperty = {id: 'p-tail', name: 'Owner', type: 'text'};
const pinnedView = {
  id: 'v-pinned',
  name: 'Pinned',
  type: 'table',
  filters: [],
  sorts: [],
  visiblePropertyIds: [source.id, tail.id],
} as DatabaseView;
const otherView = {
  id: 'v-other',
  name: 'Other',
  type: 'table',
  filters: [],
  sorts: [],
  visiblePropertyIds: [tail.id],
} as DatabaseView;
const database = {
  id: 'db-1',
  pageId: 'page-1',
  name: 'Tasks',
  schema: {properties: [source, tail], views: [pinnedView, otherView]},
} as StoredDatabase;

beforeEach(() => {
  // The view last looked at is remembered.
  localStorage.clear();
  client.getDatabase.mockReset().mockResolvedValue(database);
  client.listRows.mockReset().mockResolvedValue([]);
  client.subscribeRows.mockReset().mockReturnValue(vi.fn());
  client.createRow.mockReset().mockResolvedValue({id: 'row-form'});
  client.updateDatabase.mockReset().mockImplementation(async (_id: string, patch: Partial<StoredDatabase>) => ({
    ...database,
    ...patch,
  }));
});

afterEach(cleanup);

async function loadDatabase(): Promise<ReturnType<typeof renderHook<ReturnType<typeof useDatabase>, unknown>>> {
  const hook = renderHook(() => useDatabase('page-1', database.id));
  await waitFor(() => expect(hook.result.current.database?.id).toBe(database.id));
  return hook;
}

it('says which row a copy is of, so that the copy is as closed', async () => {
  client.getPage.mockResolvedValue({id: 'row-1', name: 'Plan', properties: {}, data: {}, parentId: null});
  client.createRow.mockResolvedValue({id: 'row-2'});
  const {result} = await loadDatabase();
  await act(() => result.current.duplicateRow('row-1'));
  expect(client.createRow).toHaveBeenCalledWith(database.id, expect.objectContaining({name: 'Plan (copy)', copyOf: 'row-1'}), {idempotencyKey: expect.any(String)});
});

function savedSchema(): StoredDatabase['schema'] {
  expect(client.updateDatabase).toHaveBeenCalledTimes(1);
  return client.updateDatabase.mock.calls[0][1].schema as StoredDatabase['schema'];
}

describe('property groups across open row and table panels', () => {
  let stored: StoredDatabase;
  beforeEach(() => {
    stored = database;
    client.getDatabase.mockImplementation(async () => structuredClone(stored));
    client.updateDatabase.mockImplementation(async (_id, patch) => {
      stored = structuredClone({...stored, ...patch});
      return structuredClone(stored);
    });
  });

  it.each(['independent', 'same field', 'deleted', 'second conflict'])('handles concurrent edits (%s)', async (scenario) => {
    const group = {id: 'g', name: 'Details'};
    stored = {...database, rev: 1, schema: {...database.schema, propertyGroups: [group]}};
    const {result} = await loadDatabase();
    const race = async () => {
      const propertyGroups = scenario === 'deleted' ? [] : [{...group, name: 'Shared'}];
      stored = {...stored, rev: stored.rev! + 1, schema: {...stored.schema, propertyGroups}};
      throw {status: 409, details: {code: 'rev-conflict', entity: {kind: 'database', id: stored.id}, current: stored}};
    };
    client.updateDatabase.mockImplementationOnce(race);
    if (scenario === 'second conflict') client.updateDatabase.mockImplementationOnce(race);

    const add = scenario === 'independent' || scenario === 'second conflict';
    if (add) await act(() => result.current.addProperty({name: 'Estimate', type: 'number', groupId: group.id}));
    else await act(() => result.current.updatePropertyGroup(group.id, {name: 'Mine'}));

    const patches = client.updateDatabase.mock.calls.map(([, patch]) => patch);
    expect(patches.map((patch) => patch.expectedRev)).toEqual(add ? [1, 2] : [1]);
    if (add) expect(patches[1].schema.properties[2].id).toBe(patches[0].schema.properties[2].id);
    expect(result.current.database).toEqual(stored);
    expect(stored.schema.propertyGroups?.[0]?.name).toBe(scenario === 'deleted' ? undefined : 'Shared');
    expect(stored.schema.properties.length).toBe(scenario === 'independent' ? 3 : 2);
    expect(pageSaveStatus('page-1')).toBe(scenario === 'independent' ? 'saved' : 'save failed');
  });

  it.each([false, true])('keeps a new group for a column someone else moved meanwhile: %s', async (moved) => {
    stored = {...database, rev: 1};
    const {result} = await loadDatabase();
    if (moved) {
      // Another person names a group the same, for the same column.
      stored = {...stored, rev: 2, schema: {
        ...stored.schema,
        propertyGroups: [{id: 'theirs', name: 'Details'}],
        properties: [{...source, groupId: 'theirs'}, tail],
      }};
    }
    let id: string | undefined;
    await act(async () => { id = await result.current.addPropertyGroup('Details', source.id); });
    await waitFor(() => expect(pageSaveStatus('page-1')).toBe(moved ? 'save failed' : 'saved'));
    expect(stored.schema.propertyGroups?.map((g) => g.id)).toEqual(moved ? expect.arrayContaining(['theirs', id]) : [id]);
    expect(stored.schema.properties[0].groupId).toBe(moved ? 'theirs' : id);
    expect(result.current.database?.schema).toEqual(stored.schema);
  });

  it('isolates a late unverified failure when the inline database changes', async () => {
    const other = {...database, id: 'other', pageId: 'other-host'};
    client.getDatabase.mockImplementation(async (id) => id === other.id ? other : database);
    const {result, rerender} = renderHook((id) => useDatabase('page-1', id), {initialProps: database.id});
    await waitFor(() => expect(result.current.database).toEqual(database));
    vi.useFakeTimers();
    try {
      client.updateDatabase.mockImplementationOnce(() => new Promise(() => {}));
      let save!: Promise<string | undefined>;
      await act(async () => { save = result.current.addPropertyGroup('Old'); });
      await act(async () => rerender(other.id));
      expect(result.current.database).toEqual(other);
      client.getDatabase.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
        await save;
      });
      expect(result.current.database).toEqual(other);
      expect(pageSaveStatus('page-1')).toBe('idle');
      expect(anyPageSavePending()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['reorder', 'add'])('keeps the row panel grouping on table %s', async (edit) => {
    const table = await loadDatabase();
    const row = await loadDatabase();
    await act(() => row.result.current.addPropertyGroup('Details'));
    const [group] = stored.schema.propertyGroups!;
    await act(() => row.result.current.updateProperty(source.id, {groupId: group.id}));

    expect(table.result.current.database?.schema.propertyGroups).toEqual([group]);
    if (edit === 'reorder') await act(() => table.result.current.reorderProperty(tail.id, source.id));
    else await act(() => table.result.current.addProperty({name: 'Estimate', type: 'number'}));

    expect(row.result.current.database?.schema).toEqual(stored.schema);
    expect(stored.schema.propertyGroups).toEqual([group]);
    expect(stored.schema.properties.find((p) => p.id === source.id)?.groupId).toBe(group.id);
    expect(stored.schema.properties.map((p) => p.name)).toEqual(edit === 'reorder'
      ? ['Owner', 'Status'] : ['Status', 'Owner', 'Estimate']);
  });

  it('moves a column into a group while someone else changes the same column and view', async () => {
    stored = {...database, rev: 1, schema: {...database.schema, properties: [{...source, groupId: 'g'}, tail], propertyGroups: [{id: 'g', name: 'Details'}]}};
    const {result} = await loadDatabase();
    client.updateDatabase.mockImplementationOnce(async () => {
      const {properties, views} = stored.schema;
      stored = {...stored, rev: 2, schema: {
        ...stored.schema,
        properties: properties.map((p) => (p.id === tail.id ? {...p, name: 'Lead'} : p)),
        views: views.map((v) => (v.id === pinnedView.id ? {...v, wrapCells: true} : v)),
      }};
      throw {status: 409, details: {code: 'rev-conflict', entity: {kind: 'database', id: stored.id}, current: stored}};
    });
    await act(() => result.current.placeColumn(pinnedView.id, tail.id, {id: source.id, side: 'before', groupId: 'g'}));
    expect(stored.schema.properties).toEqual([{...source, groupId: 'g'}, {...tail, name: 'Lead', groupId: 'g'}]);
    expect(stored.schema.views[0]).toEqual({...pinnedView, wrapCells: true, visiblePropertyIds: [tail.id, source.id]});
    await act(() => result.current.placeColumn(pinnedView.id, tail.id, {id: source.id, side: 'after'}));
    expect(stored.schema.properties[1]).toEqual({...tail, name: 'Lead'});
    expect(stored.schema.properties[0].groupId).toBe('g');
  });

  it('saves nothing when a column is dropped where it already is', async () => {
    const {result} = await loadDatabase();
    await act(() => result.current.placeColumn(pinnedView.id, tail.id, {id: tail.id, side: 'before'}));
    await act(() => result.current.placeColumn(pinnedView.id, tail.id, {id: source.id, side: 'after'}));
    expect(client.updateDatabase).not.toHaveBeenCalled();
    await act(() => result.current.placeColumn(pinnedView.id, tail.id, {id: source.id, side: 'before'}));
    expect(client.updateDatabase).toHaveBeenCalledTimes(1);
  });

  it('keeps both edits when adding inside a group and changing a view at the same time', async () => {
    stored = {...database, schema: {...database.schema, propertyGroups: [{id: 'g', name: 'Details'}]}};
    const table = await loadDatabase();
    const row = await loadDatabase();
    await act(async () => {
      await Promise.all([
        table.result.current.renameView(pinnedView.id, 'Renamed'),
        row.result.current.addProperty({name: 'Estimate', type: 'number', groupId: 'g'}),
      ]);
    });
    expect(stored.schema.views[0].name).toBe('Renamed');
    expect(stored.schema.properties[2]).toMatchObject({name: 'Estimate', groupId: 'g'});
  });

  it.each(['hide first', 'add first', 'initially unpinned'])('merges column visibility across panels (%s)', async (order) => {
    if (order === 'initially unpinned') {
      stored = {...database, schema: {...database.schema, views: [{...pinnedView, visiblePropertyIds: undefined}, otherView]}};
    }
    const hide = (await loadDatabase()).result.current;
    const add = (await loadDatabase()).result.current;
    await act(async () => {
      const hideStatus = () => hide.updateView(pinnedView.id, {visiblePropertyIds: [tail.id]});
      const addEstimate = () => add.addProperty({name: 'Estimate', type: 'number'});
      await Promise.all(order === 'add first' ? [addEstimate(), hideStatus()] : [hideStatus(), addEstimate()]);
    });
    expect(stored.schema.views[0].visiblePropertyIds).toEqual([tail.id, stored.schema.properties[2].id]);
    expect(stored.schema.views[1]).toEqual(otherView);
  });

  it.each(['getDatabase', 'updateDatabase'] as const)('rolls back on %s failure and keeps it visible through a body save', async (method) => {
    const {result, unmount} = await loadDatabase();
    client[method].mockRejectedValueOnce(new Error('offline'));
    await act(() => result.current.addPropertyGroup('Details'));
    expect(result.current.database).toEqual(database);
    expect(anyPageSavePending()).toBe(false);
    setPageSaveStatus('page-1', 'saved');
    expect(pageSaveStatus('page-1')).toBe('save failed');
    setPageSaveStatus('page-1', null);
    await act(() => result.current.addPropertyGroup('Details'));
    expect(stored.schema.propertyGroups).toHaveLength(1);
    expect(pageSaveStatus('page-1')).toBe('saved');
    unmount();
    expect(pageSaveStatus('page-1')).toBe('idle');
  });

  it('keeps an inline failure visible through an already queued success without blocking restart', async () => {
    const {result} = renderHook(() => useDatabase('page-1', database.id), {
      wrapper: ({children}) => <MeetingPageContext.Provider value="host">{children}</MeetingPageContext.Provider>,
    });
    await waitFor(() => expect(result.current.database).toEqual(database));
    client.updateDatabase.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await Promise.all([result.current.addPropertyGroup('Details'), result.current.renameView(pinnedView.id, 'Later')]);
    });
    expect(stored.schema.propertyGroups).toBeUndefined();
    expect(stored.schema.views[0].name).toBe('Later');
    expect(pageSaveStatus('host')).toBe('save failed');
    expect(pageSaveStatus('page-1')).toBe('idle');
    expect(anyPageSavePending()).toBe(false);
    setPageSaveStatus('host', 'saving');
    expect(anyPageSavePending()).toBe(true);
    setPageSaveStatus('host', null);
    await act(() => result.current.addPropertyGroup('Retry'));
    expect(pageSaveStatus('host')).toBe('saved');
  });

  it('keeps a healthy five-second save in progress until it succeeds', async () => {
    const {result} = await loadDatabase();
    vi.useFakeTimers();
    try {
      client.updateDatabase.mockImplementationOnce((_id, patch) => new Promise((resolve) => {
        setTimeout(() => resolve({...database, ...patch}), 5000);
      }));
      await act(async () => {
        const save = result.current.addPropertyGroup('Details');
        await vi.advanceTimersByTimeAsync(4999);
        expect(pageSaveStatus('page-1')).toBe('saving');
        await vi.advanceTimersByTimeAsync(1);
        await save;
      });
      expect(result.current.database?.schema.propertyGroups?.[0].name).toBe('Details');
      expect(pageSaveStatus('page-1')).toBe('saved');
      expect(client.getDatabase).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['absent', 'offline', 'stalled'])('checks an unanswered save before rollback (%s)', async (verification) => {
    const {result} = await loadDatabase();
    vi.useFakeTimers();
    try {
      client.updateDatabase.mockImplementationOnce(() => new Promise(() => {}));
      client.getDatabase.mockResolvedValueOnce(database);
      if (verification === 'offline') client.getDatabase.mockRejectedValueOnce(new Error('offline'));
      if (verification === 'stalled') client.getDatabase.mockImplementationOnce(() => new Promise(() => {}));
      await act(async () => {
        const save = result.current.addPropertyGroup('Details');
        await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
        if (verification === 'stalled') await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
        await save;
      });
      expect(client.getDatabase).toHaveBeenCalledTimes(3);
      expect(pageSaveStatus('page-1')).toBe('save failed');
      if (verification === 'absent') {
        expect(result.current.database).toEqual(database);
        expect(anyPageSavePending()).toBe(false);
      } else {
        expect(result.current.database?.schema.propertyGroups?.[0].name).toBe('Details');
        expect(anyPageSavePending()).toBe(true);
        client.getDatabase.mockRejectedValueOnce(new Error('still offline'));
        await act(() => result.current.renameView(pinnedView.id, 'Offline'));
        expect(result.current.database?.schema.propertyGroups?.[0].name).toBe('Details');
        expect(result.current.database?.schema.views[0].name).toBe(pinnedView.name);
        expect(anyPageSavePending()).toBe(true);
        // A fresh snapshot settles the unknown result, including when the
        // next PATCH fails and the panel restores its successful preflight.
        if (verification === 'offline') client.updateDatabase.mockRejectedValueOnce(new Error('rejected'));
        await act(() => result.current.renameView(pinnedView.id, 'Later'));
        expect(result.current.database).toEqual(stored);
        expect(pageSaveStatus('page-1')).toBe(verification === 'offline' ? 'save failed' : 'saved');
        expect(anyPageSavePending()).toBe(false);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes without waiting for a pending schema save', async () => {
    const {result, unmount} = await loadDatabase();
    vi.useFakeTimers();
    try {
      client.updateDatabase.mockImplementationOnce(() => new Promise(() => {}));
      let save!: Promise<string | undefined>;
      await act(async () => { save = result.current.addPropertyGroup('Details'); });
      expect(pageSaveStatus('page-1')).toBe('saving');
      unmount();
      expect(anyPageSavePending()).toBe(false);
      await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
      await save;
      expect(pageSaveStatus('page-1')).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts the same group deletion on both sides', async () => {
    stored = {...database, schema: {...database.schema, propertyGroups: [{id: 'g', name: 'Shared'}]}};
    const {result} = await loadDatabase();
    stored = {...database, rev: 2, schema: {...database.schema, propertyGroups: []}};
    await act(() => result.current.deletePropertyGroup('g'));
    expect(result.current.database?.schema.propertyGroups).toEqual([]);
    expect(pageSaveStatus('page-1')).toBe('saved');
  });

  it('verifies a cleared database name when the response misses the deadline', async () => {
    const {result} = await loadDatabase();
    vi.useFakeTimers();
    try {
      client.updateDatabase.mockImplementationOnce((_id, patch) => {
        stored = {...stored, ...patch};
        return new Promise(() => {});
      });
      await act(async () => {
        const save = result.current.renameDatabase('');
        await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
        await save;
      });
      expect(result.current.database?.name).toBeNull();
      expect(pageSaveStatus('page-1')).toBe('saved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not replay a late conflict after the save deadline and a newer edit', async () => {
    stored = {...database, rev: 1};
    const {result} = await loadDatabase();
    vi.useFakeTimers();
    try {
      let rejectLate!: () => void;
      client.updateDatabase.mockImplementationOnce(() => new Promise((_, reject) => {
        rejectLate = () => reject({details: {code: 'rev-conflict', entity: {kind: 'database', id: stored.id}, current: stored}});
      }));
      await act(async () => {
        const first = result.current.addPropertyGroup('Expired');
        await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS);
        await first;
      });
      expect(pageSaveStatus('page-1')).toBe('save failed');
      client.updateDatabase.mockImplementationOnce(async (_id, patch) => {
        stored = {...stored, schema: patch.schema, rev: 2};
        return stored;
      });
      await act(() => result.current.renameView(pinnedView.id, 'Newer'));
      await act(async () => rejectLate());
      expect(client.updateDatabase.mock.calls.map(([, patch]) => patch.expectedRev)).toEqual([1, 1]);
      expect(stored.schema.views[0].name).toBe('Newer');
      expect(result.current.database).toEqual(stored);
      expect(pageSaveStatus('page-1')).toBe('saved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases a stalled write and reads the late commit before applying the queued edit', async () => {
    const {result} = await loadDatabase();
    vi.useFakeTimers();
    try {
      let finish!: () => void;
      client.updateDatabase.mockImplementationOnce((_id, patch) => new Promise((resolve) => {
        finish = () => {
          stored = {...stored, ...patch};
          resolve(stored);
        };
      }));
      client.getDatabase.mockResolvedValueOnce(database).mockImplementationOnce(async () => {
        // The timed-out PATCH commits as the next GET reaches the server.
        finish();
        return structuredClone(stored);
      });
      await act(async () => {
        const first = result.current.addPropertyGroup('Details');
        const second = result.current.renameView(pinnedView.id, 'Later');
        await vi.advanceTimersByTimeAsync(SCHEMA_SAVE_TIMEOUT_MS - 1);
        expect(client.updateDatabase).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(client.updateDatabase).toHaveBeenCalledTimes(2);
        await Promise.all([first, second]);
      });
      expect(client.getDatabase).toHaveBeenCalledTimes(4); // load, preflight, verification, queued preflight
      expect(stored.schema.propertyGroups?.[0].name).toBe('Details');
      expect(stored.schema.views[0].name).toBe('Later');
      expect(result.current.database).toEqual(stored);
      expect(pageSaveStatus('page-1')).toBe('saved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('inherits the anchor group when inserting beside a grouped column', async () => {
    const {result} = await loadDatabase();
    // A different window grouped the anchor since this table loaded.
    stored = {...database, schema: {
      ...database.schema, propertyGroups: [{id: 'g', name: 'Details'}], properties: [{...source, groupId: 'g'}, tail],
    }};
    await act(() => result.current.insertProperty({name: 'Estimate', type: 'number'}, source.id, 'right'));
    expect(stored.schema.properties.map((p) => p.groupId)).toEqual(['g', 'g', undefined]);
  });
});

describe('property insertion in pinned database views', () => {
  it.each(['add', 'duplicate'])('shows only the new property after %s in a title-only view', async (action) => {
    const titleOnly = {...pinnedView, visiblePropertyIds: ['title']};
    client.getDatabase.mockResolvedValue({...database, schema: {...database.schema, views: [titleOnly, otherView]}});
    const {result} = await loadDatabase();

    if (action === 'add') await act(() => result.current.addProperty({name: 'Estimate', type: 'number'}));
    else await act(() => result.current.duplicateProperty(source.id));

    const schema = savedSchema();
    const created = schema.properties.find((p) => p.id !== source.id && p.id !== tail.id);
    expect(created).toBeDefined();
    expect(visibleProperties(schema.properties, schema.views[0])).toEqual([created]);
    expect(schema.views[1]).toBe(otherView);
  });

  it('inserts a new property beside its anchor in the requested pinned view', async () => {
    const {result} = await loadDatabase();

    await act(() => result.current.insertProperty({name: 'Estimate', type: 'number'}, source.id, 'right', pinnedView.id));

    const schema = savedSchema();
    const inserted = schema.properties[1];
    expect(inserted.name).toBe('Estimate');
    expect(schema.views[0].visiblePropertyIds).toEqual([source.id, inserted.id, tail.id]);
    expect(schema.views[1]).toBe(otherView);
  });

  it('duplicates a property beside its source in the active pinned view', async () => {
    const {result} = await loadDatabase();

    await act(() => result.current.duplicateProperty(source.id));

    const schema = savedSchema();
    const copy = schema.properties[1];
    expect(copy).toMatchObject({name: 'Status copy', type: source.type});
    expect(copy.id).not.toBe(source.id);
    expect(schema.views[0].visiblePropertyIds).toEqual([source.id, copy.id, tail.id]);
    expect(schema.views[1]).toBe(otherView);
  });
});

describe('database form mutations and row blindness', () => {
  const formView = {
    id: 'v-form',
    name: 'Intake',
    type: 'form',
    filters: [],
    sorts: [],
    visiblePropertyIds: [source.id],
    formFields: {[source.id]: {required: true}},
    formConfig: {acceptingResponses: true},
  } as DatabaseView;
  const formDatabase = {
    ...database,
    schema: {properties: [source, tail], views: [pinnedView, formView]},
  } as StoredDatabase;

  it('mints and maps a page-hidden form field in one schema write', async () => {
    client.getDatabase.mockResolvedValue(formDatabase);
    client.updateDatabase.mockImplementation(async (_id: string, patch: Partial<StoredDatabase>) => ({...formDatabase, ...patch}));
    const {result} = await loadDatabase();
    act(() => result.current.setActiveViewId(formView.id));

    let propertyId: string | undefined;
    await act(async () => {
      propertyId = await result.current.addPropertyForViewList(
        formView.id,
        {name: 'Private note', type: 'text'},
        {pageHidden: true, formField: {help: 'Only on the form'}},
      );
    });

    expect(client.updateDatabase).toHaveBeenCalledTimes(1);
    const schema = savedSchema();
    const property = schema.properties.find((candidate) => candidate.id === propertyId);
    expect(property).toMatchObject({name: 'Private note', type: 'text', pageHidden: true});
    const savedForm = schema.views.find((candidate) => candidate.id === formView.id)!;
    expect(savedForm.visiblePropertyIds).toEqual([source.id, propertyId]);
    expect(savedForm.formFields?.[propertyId!]).toEqual({help: 'Only on the form'});
  });

  it('does not load or subscribe to rows while a form view is active', async () => {
    client.getDatabase.mockResolvedValue({...formDatabase, schema: {...formDatabase.schema, views: [formView, pinnedView]}});
    await loadDatabase();

    expect(client.listRows).not.toHaveBeenCalled();
    expect(client.subscribeRows).not.toHaveBeenCalled();
  });

  it('says that a form’s rows are not loaded, also after a table’s were', async () => {
    client.getDatabase.mockResolvedValue({...formDatabase, schema: {...formDatabase.schema, views: [pinnedView, formView]}});
    const {result} = await loadDatabase();
    await waitFor(() => expect(result.current.rowsLoaded).toBe(true));
    act(() => result.current.setActiveViewId(formView.id));
    // A board that comes next would take every lane for an empty one.
    expect(result.current.rowsLoaded).toBe(false);
    act(() => result.current.setActiveViewId(pinnedView.id));
    await waitFor(() => expect(result.current.rowsLoaded).toBe(true));
  });

  it('submits through createRow without refreshing the row stream', async () => {
    client.getDatabase.mockResolvedValue({...formDatabase, schema: {...formDatabase.schema, views: [formView, pinnedView]}});
    const {result} = await loadDatabase();

    await act(() => result.current.submitFormRow({[source.id]: 'ready'}));
    expect(client.createRow).toHaveBeenLastCalledWith(formDatabase.id, {
      name: null,
      properties: {
        [source.id]: 'ready',
        [FORM_SUBMISSION_PROPERTY_ID]: {
          submittedViaViewId: formView.id,
          submittedAt: expect.any(String),
        },
      },
    }, {idempotencyKey: expect.any(String)});
    const lastCreate = client.createRow.mock.calls[client.createRow.mock.calls.length - 1];
    const marker = lastCreate?.[1].properties?.[FORM_SUBMISSION_PROPERTY_ID] as DatabaseFormSubmissionMarker;
    expect(new Date(marker.submittedAt).toISOString()).toBe(marker.submittedAt);

    await act(() => result.current.submitFormRow({[source.id]: 'named'}, 'Intake response'));
    expect(client.createRow).toHaveBeenLastCalledWith(formDatabase.id, {
      name: 'Intake response',
      properties: {
        [source.id]: 'named',
        [FORM_SUBMISSION_PROPERTY_ID]: {
          submittedViaViewId: formView.id,
          submittedAt: expect.any(String),
        },
      },
    }, {idempotencyKey: expect.any(String)});
    expect(client.listRows).not.toHaveBeenCalled();
    expect(client.subscribeRows).not.toHaveBeenCalled();
  });

  it('refuses to delete the only non-form view but allows deleting a form', async () => {
    client.getDatabase.mockResolvedValue(formDatabase);
    client.updateDatabase.mockImplementation(async (_id: string, patch: Partial<StoredDatabase>) => ({...formDatabase, ...patch}));
    const first = await loadDatabase();

    await act(() => first.result.current.deleteView(pinnedView.id));
    expect(client.updateDatabase).not.toHaveBeenCalled();

    cleanup();
    client.getDatabase.mockResolvedValue(formDatabase);
    const second = await loadDatabase();
    await act(() => second.result.current.deleteView(formView.id));
    expect(savedSchema().views).toEqual([pinnedView]);
  });

  it('scrubs a deleted column and queues a one-time notice only for affected forms', async () => {
    const otherForm = {
      ...formView,
      id: 'v-other-form',
      name: 'Other form',
      visiblePropertyIds: [tail.id],
      formFields: {[tail.id]: {}},
    } as DatabaseView;
    const withTwoForms = {
      ...formDatabase,
      schema: {properties: [source, tail], views: [pinnedView, formView, otherForm]},
    } as StoredDatabase;
    client.getDatabase.mockResolvedValue(withTwoForms);
    client.updateDatabase.mockImplementation(async (_id: string, patch: Partial<StoredDatabase>) => ({
      ...withTwoForms,
      ...patch,
    }));
    const {result} = await loadDatabase();

    await act(() => result.current.deleteProperty(source.id));

    const schema = savedSchema();
    expect(schema.properties.map((property) => property.id)).toEqual([tail.id]);
    expect(schema.views.find((view) => view.id === formView.id)).toMatchObject({
      visiblePropertyIds: [],
      formFields: {},
    });
    expect(result.current.removedFormFieldNotices).toEqual({[formView.id]: [source.name]});

    act(() => result.current.consumeRemovedFormFieldNotice(formView.id));
    expect(result.current.removedFormFieldNotices).toEqual({});
  });
});
