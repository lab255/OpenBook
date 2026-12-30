import '@/i18n/__tests__/loadCatalogs';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {setLocale, t} from '@/i18n';
import PresentMode from '../PresentMode';
import {createDoc} from '@/blockeditor/model';
import {holdDoc, registerOpenDoc} from '@/lib/openDocs';
import {MeetingSessionHost, RecordingBubble} from '../MeetingSessionHost';

const state = vi.hoisted(() => ({
  go: vi.fn(),
  confirm: vi.fn(async () => true),
  client: {},
  access: 'yes',
  present: true,
  setClient: vi.fn(),
  sessions: [] as {pageId: string; blockId: string; chunks: {phase: string}[]; waits?: boolean; unsaved?: boolean; error?: string; active?: boolean; discard?: ReturnType<typeof vi.fn>; visible: boolean; readOnly: boolean; mode: string; elapsedMs: number; pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>}[],
}));
vi.mock('@/data', () => ({useData: () => state.client}));
vi.mock('@/lib/useCanWrite', () => ({usePageAccess: () => ({access: state.access})}));
vi.mock('../appearance/PageCustomiseBody', () => ({usePageThemeStyle: () => undefined}));
vi.mock('@/blockeditor/PresentBlocks', () => ({PresentBlocks: () => <p>Slide without a meeting</p>}));
vi.mock('@/providers/ConfirmProvider', () => ({useConfirm: () => state.confirm}));
vi.mock('@/providers', () => ({useNavigation: () => ({selectPageAtBlock: state.go, pageLabel: () => 'Slides'}), useHud: () => ({hud: {present: {open: state.present, mode: 'fullscreen', pageId: 'slides'}}, setHud: vi.fn()})}));
vi.mock('@/blockeditor/meetingSessions', async (original) => ({
  ...await original<typeof import('@/blockeditor/meetingSessions')>(),
  setMeetingSessionClient: state.setClient,
  activeSessions: () => state.sessions,
  meetingSessions: () => state.sessions,
  waitsForAuthor: (one: {waits?: boolean}) => !!one.waits,
}));
afterEach(() => { cleanup(); state.sessions = []; state.access = 'yes'; state.present = true; state.go.mockClear(); state.confirm.mockClear(); setLocale('en'); vi.useRealTimers(); });
const session = (blockId = 'block') => ({pageId: 'page', blockId, chunks: [], visible: false, readOnly: false, active: true, mode: 'recording', elapsedMs: 2000, pause: vi.fn(), resume: vi.fn(), stop: vi.fn()});

describe('recording bubble', () => {
  it('controls off-page capture, updates elapsed without announcing ticks, and navigates to the block anchor', () => {
    vi.useFakeTimers();
    const current = session(); state.sessions = [current];
    const view = render(<RecordingBubble canWrite />);
    expect(screen.getByRole('complementary', {name: 'Recording sessions'})).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Recording');
    current.elapsedMs = 3000;
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByLabelText('Elapsed recording time').textContent).toBe('0:03');
    expect(screen.getByRole('status').textContent).toBe('Recording');
    fireEvent.click(screen.getByRole('button', {name: 'Pause'})); expect(current.pause).toHaveBeenCalledOnce();
    current.mode = 'paused'; view.rerender(<RecordingBubble canWrite />);
    fireEvent.click(screen.getByRole('button', {name: 'Resume'})); expect(current.resume).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', {name: 'Go to meeting'})); expect(state.go).toHaveBeenCalledWith('page', 'block');
    fireEvent.click(screen.getByRole('button', {name: 'Stop'})); expect(current.stop).toHaveBeenCalledOnce();
  });

  it('stacks sessions and hides controls for visible blocks, viewers, read-only and idle sessions', () => {
    const first = session(); const second = session('second'); state.sessions = [first, second];
    const view = render(<RecordingBubble canWrite />);
    expect(screen.getAllByRole('button', {name: 'Stop'})).toHaveLength(2);
    first.visible = true; view.rerender(<RecordingBubble canWrite />);
    expect(screen.getAllByRole('button', {name: 'Stop'})).toHaveLength(1);
    view.rerender(<RecordingBubble canWrite={false} />); expect(screen.queryByRole('button')).toBeNull();
    second.readOnly = true; view.rerender(<RecordingBubble canWrite />); expect(screen.queryByRole('button')).toBeNull();
    second.readOnly = false; second.mode = 'done'; view.rerender(<RecordingBubble canWrite />); expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps two recordings of the same block apart', () => {
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = {...session(), waits: true}; const second = session(); state.sessions = [first, second];
    const view = render(<RecordingBubble canWrite />);
    expect(screen.getAllByText(/Not saved|^Recording$/, {selector: 'div > span'})).toHaveLength(2);
    state.sessions = [second]; view.rerender(<RecordingBubble canWrite />);
    expect(screen.queryByRole('button', {name: 'Discard'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Stop'})); expect(second.stop).toHaveBeenCalledOnce();
    expect(complaints).not.toHaveBeenCalled();
    complaints.mockRestore();
  });

  it.each(['en', 'de', 'ja', 'zh'] as const)('labels the region and navigation in %s', (locale) => {
    setLocale(locale); state.sessions = [session()];
    render(<RecordingBubble canWrite />);
    expect(screen.getByRole('complementary', {name: t('meetingBlock.recordingSessions')})).toBeTruthy();
    expect(screen.getByRole('button', {name: t('meetingBlock.goToMeeting')})).toBeTruthy();
  });
});

it('goes on recording, and shows that it does, until the library says that nothing can be written', () => {
  const current = {...session(), setReadOnly: vi.fn()};
  state.sessions = [current]; state.present = false; state.access = 'waiting';
  const view = render(<MeetingSessionHost />);
  expect(current.setReadOnly).not.toHaveBeenCalled();
  expect(screen.getByRole('button', {name: 'Stop'})).toBeTruthy();
  state.access = 'no'; view.rerender(<MeetingSessionHost />);
  expect(current.setReadOnly).toHaveBeenCalledExactlyOnceWith(true);
});

it('shows detached failed recordings and confirms discard', async () => {
  const current = {...session(), active: false, mode: 'done', unsaved: true, chunks: [{phase: 'uploadFailed'}], error: '403: upload failed', discard: vi.fn()};
  state.sessions = [current]; render(<RecordingBubble canWrite />);
  expect(screen.getByRole('status').textContent).toContain('403');
  expect(screen.getByText('Upload failed')).toBeTruthy();
  expect(screen.queryByLabelText('Elapsed recording time')).toBeNull();
  expect(screen.getByRole('button', {name: 'Go to meeting'})).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Discard'})); });
  expect(current.discard).toHaveBeenCalledOnce();
  expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({description: 'This audio hasn\'t been saved to the page and can\'t be recovered.'}));
});

it('says only that a recording of somebody else isn’t saved, unless their page is open and says so', async () => {
  const current = {...session(), active: false, mode: 'processing', waits: true, visible: true, unsaved: true, error: 'Upload to Board meeting failed', discard: vi.fn()};
  state.sessions = [current];
  const view = render(<RecordingBubble canWrite={false} />);
  expect(screen.getByRole('status').textContent).toBe('Not saved: a recording from another account');
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Discard']);
  expect(view.container.textContent).not.toContain('Board');
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Discard'})); });
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(current.discard).toHaveBeenCalledOnce();
  const release = holdDoc('page', createDoc(), 'i#mira');
  view.rerender(<RecordingBubble canWrite={false} />);
  expect(screen.queryByRole('button')).toBeNull();
  release();
});

it('keeps attached recording controls operable in present mode without a meeting block', () => {
  const current = {...session(), visible: true}; state.sessions = [current];
  render(<RecordingBubble canWrite presenting />);
  fireEvent.click(screen.getByRole('button', {name: 'Pause'})); expect(current.pause).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', {name: 'Stop'})); expect(current.stop).toHaveBeenCalledOnce();
});


it('portals operable recording controls into the present dialog above a slide without a meeting', () => {
  const current = {...session(), visible: true}; state.sessions = [current];
  const unregister = registerOpenDoc('slides', createDoc([{type: 'paragraph', text: 'A slide'}]));
  const view = render(<PresentMode />);
  const dialog = screen.getByRole('dialog', {name: 'Present'});
  const bubble = screen.getByRole('complementary', {name: 'Recording sessions'});
  expect(dialog.contains(bubble)).toBe(true);
  expect(view.container.contains(bubble)).toBe(false);
  const stop = screen.getByRole('button', {name: 'Stop'});
  stop.focus(); expect(document.activeElement).toBe(stop);
  fireEvent.click(stop); expect(current.stop).toHaveBeenCalledOnce();
  view.unmount(); unregister();
});


it('stops sessions before clearing or replacing the client on host cleanup', () => {
  const current = session(); state.sessions = [current]; state.setClient.mockClear();
  const view = render(<MeetingSessionHost />);
  state.client = {}; view.rerender(<MeetingSessionHost />);
  expect(current.stop).toHaveBeenCalledOnce();
  expect(state.setClient.mock.calls.map(([value]) => value)).toEqual([expect.any(Object), null, state.client]);
  expect(current.stop.mock.invocationCallOrder[0]).toBeLessThan(state.setClient.mock.invocationCallOrder[1]);
  view.unmount();
});

it('uses a short attention label while announcing the full non-upload error', () => {
  state.sessions = [{...session(), active: false, error: 'Keep this page open to recover audio.'}];
  render(<RecordingBubble canWrite />);
  expect(screen.getByText('Needs attention')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('Keep this page open to recover audio.');
});
