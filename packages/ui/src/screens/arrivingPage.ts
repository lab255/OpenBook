import {createContext, type RefObject} from 'react';
import type * as Y from 'yjs';
import type {BlockEditorHandle} from '@/blockeditor/BlockEditor';
import type {PageDocumentProps, PageTitleHandle} from './pageChrome';

/** A page from the library that has loaded and can be written in. */
export interface Arrival {
  doc: Y.Doc;
  page: RefObject<Pick<PageDocumentProps, 'title' | 'onTitleChange' | 'onTitleActiveChange' | 'onIconChange'>>;
  titleRef: RefObject<PageTitleHandle | null>;
  editorRef: RefObject<BlockEditorHandle | null>;
}

/** What to call once a page is loaded, or can't be, that a new page's stand-in waits for. Null for
 *  any other page. */
export const ArrivingPage = createContext<{arrive(arrival: Arrival): () => void; fail(error: unknown): void} | null>(null);
