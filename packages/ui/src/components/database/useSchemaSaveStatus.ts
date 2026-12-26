import {useCallback, useEffect, useId, useRef} from 'react';
import {setPageSaveStatus} from '@/lib/pageSaveStatus';

// Each mounted panel owns its status. Neither a body save nor another
// database on the same page can clear this panel's failure.
export function useSchemaSaveStatus(pageId: string | null) {
  const source = `schema:${useId()}` as const;
  const version = useRef(0);
  useEffect(() => () => {
    version.current++;
    setPageSaveStatus(pageId, null, source);
  }, [pageId, source]);
  return useCallback(async <T>(write: Promise<T>) => {
    const ticket = ++version.current;
    setPageSaveStatus(pageId, 'saving', source);
    try {
      const result = await write;
      if (version.current === ticket) setPageSaveStatus(pageId, 'saved', source);
      return result;
    } catch (error) {
      if (version.current === ticket) setPageSaveStatus(pageId, 'save failed', source);
      throw error;
    }
  }, [pageId, source]);
}
