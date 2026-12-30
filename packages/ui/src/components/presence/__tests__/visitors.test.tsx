import {createRef} from 'react';
import {act, cleanup, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {Awareness} from 'y-protocols/awareness';
import * as Y from 'yjs';
import {createDoc} from '@/blockeditor';
import {CanvasPresence} from '@/blockeditor/canvas/CanvasPresence';
import {registerOpenAwareness} from '@/lib/openAwareness';
import {registerOpenDoc} from '@/lib/openDocs';
import {TooltipProvider} from '@/components/ui/tooltip';
import {PresenceAvatars} from '../PresenceAvatars';
import {RemoteCursors} from '../RemoteCursors';

const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
const PEERS = [
  {name: 'Eliot (visitor)', visitor: 'Eliot', id: 'guest:Eliot'},
  {name: 'Visitor', visitor: '', id: 'guest:anonymous'},
  {name: '\u202EavE', id: 'i#eve'},
  {name: 'Ada Able', id: 'i#ada'},
];
/** Who is here, with a caret in block `b` and a pointer on canvas `c`. */
function present(doc: Y.Doc, anchor: unknown = null) {
  const awareness = new Awareness(doc);
  PEERS.forEach((user, i) => awareness.states.set(i + 1, {
    user: {color: '#5b8def', ...user}, selection: {blockId: 'b', anchor, head: null},
    canvas: {v: 1, blockId: 'c', cursor: {x: 5, y: 5}, tool: 'pen', selectedShapeIds: [], selectionTruncated: false},
  }));
  return awareness;
}

const undo: Array<() => void> = [];
afterEach(() => { cleanup(); undo.splice(0).forEach((one) => one()); vi.restoreAllMocks(); });

describe('a visitor among those who are here', () => {
  it('has the mark next to their name, in the list of who is here', () => {
    const awareness = present(new Y.Doc());
    undo.push(registerOpenAwareness('p', awareness), () => awareness.destroy());
    render(<TooltipProvider><PresenceAvatars pageId="p" /></TooltipProvider>);
    const told = Object.fromEntries(screen.getAllByRole('img').map((one) => [plain(one.getAttribute('aria-label')), one.textContent]));
    expect(told).toEqual({'Eliot (visitor)': 'E', Visitor: 'V', '�avE': '�', 'Ada Able': 'AA'});
  });

  it('has it at their cursor, where a long name is cut and the mark is not', () => {
    const doc = createDoc([{id: 'b', type: 'paragraph', text: 'Hello'}] as never);
    const text = (doc.getArray('blocks').get(0) as Y.Map<Y.Text>).get('text')!;
    const awareness = present(doc, Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 2)));
    undo.push(registerOpenDoc('p', doc), registerOpenAwareness('p', awareness), () => awareness.destroy());
    const container = document.createElement('div');
    container.innerHTML = '<div data-block-text="b">Hello</div>';
    document.body.append(container);
    undo.push(() => container.remove());
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    Range.prototype.getClientRects = () => [new DOMRect(1, 1, 1, 10)] as never;
    const ref = createRef<HTMLElement>() as {current: HTMLElement | null};
    ref.current = container;
    act(() => { render(<RemoteCursors pageId="p" containerRef={ref} />); });
    const labels = [...container.querySelectorAll('.obe-rcursor-label')].map((label) => [...label.children].map((part) => [plain(part.textContent), part.className]));
    expect(labels).toHaveLength(4);
    expect(labels).toContainEqual([['Eliot', 'truncate'], ['(visitor)', 'shrink-0']]);
    expect(labels).toContainEqual([['Visitor', 'truncate']]);
    expect(labels).toContainEqual([['�avE', 'truncate']]);
  });

  it('has it at their pointer on a canvas', () => {
    const awareness = present(new Y.Doc());
    undo.push(() => awareness.destroy());
    render(<CanvasPresence awareness={awareness} blockId="c" shapes={[]} camera={{x: 0, y: 0, zoom: 1} as never} width={100} height={100} />);
    const told = screen.getAllByRole('img').map((one) => [plain(one.getAttribute('aria-label')), plain(one.textContent)]);
    expect(told).toEqual([['Eliot (visitor), pen', 'Eliot(visitor)'], ['Visitor, pen', 'Visitor'], ['�avE, pen', '�avE'], ['Ada Able, pen', 'Ada Able']]);
  });
});
