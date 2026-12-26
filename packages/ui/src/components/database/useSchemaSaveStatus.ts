import {useCallback, useEffect, useId, useRef} from 'react';
import {UnverifiedSchemaSaveError} from './saveDatabaseSchema';
import {setPageSaveStatus} from '@/lib/pageSaveStatus';

// Keep the rollback message independent of work still in flight. Only a save
// started after the failure can acknowledge it, even within the same panel.
export function useSchemaSaveStatus(pageId: string | null, databaseId?: string | null) {
  const source = `schema:${useId()}:${databaseId ?? pageId}` as const;
  const failure = `${source}:rollback` as const;
  const unverified = `${source}:unverified` as const;
  const settle = useCallback(() => setPageSaveStatus(pageId, null, unverified), [pageId, unverified]);
  const panel = useRef({pending: 0, failures: 0});
  useEffect(() => () => {
    panel.current = {pending: 0, failures: 0};
    setPageSaveStatus(pageId, null, source);
    setPageSaveStatus(pageId, null, failure);
    settle();
  }, [pageId, source, failure, settle]);
  const trackSave = useCallback(async <T>(write: Promise<T>) => {
    const state = panel.current;
    const failures = state.failures;
    if (++state.pending === 1) setPageSaveStatus(pageId, 'saving', source);
    try {
      const result = await write;
      if (panel.current === state && failures === state.failures) {
        settle();
        setPageSaveStatus(pageId, null, failure);
      }
      return result;
    } catch (error) {
      state.failures++;
      if (panel.current === state) {
        setPageSaveStatus(pageId, 'save failed', error instanceof UnverifiedSchemaSaveError ? unverified : failure);
      }
      throw error;
    } finally {
      if (--state.pending === 0 && panel.current === state) setPageSaveStatus(pageId, 'saved', source);
    }
  }, [pageId, source, failure, unverified, settle]);
  return {trackSave, settle};
}
