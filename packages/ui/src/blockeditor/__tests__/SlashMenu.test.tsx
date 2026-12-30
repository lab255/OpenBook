import {describe, it, expect, afterEach, vi} from 'vitest';
import {render, screen, cleanup, act, fireEvent} from '@testing-library/react';
import {renderHook} from '@testing-library/react';
import {createDoc, rootBlocks} from '../model';
import {useBlockEditor} from '../useBlockEditor';
import {registerReactiveBlocks} from '../reactiveBlocks';
import {registerFormBlock} from '../FormBlockView';
import {SlashMenu} from '../SlashMenu';
import {BlockEditor} from '../BlockEditor';
import {MENU_FILL} from '@/components/ui/fluid-hover';
import {setPageLinkBridge, type PageLinkBridge} from '@/lib/pageLinks';
import {I18nProvider} from '@/providers';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderMenu(pageId?: string, onLink?: () => void) {
  registerReactiveBlocks(); // gives the menu an "interactive" item (the slider)
  registerFormBlock();
  const doc = createDoc([{id: 'x', type: 'paragraph'}]);
  const {result} = renderHook(() => useBlockEditor(doc));
  return render(
    <SlashMenu
      state={{open: true, blockId: 'x', anchorOffset: 0, query: '', index: 0}}
      editor={result.current}
      anchorEl={null}
      rootEl={null}
      onClose={() => {}}
      pageId={pageId}
      onLink={onLink}
    />,
  );
}

describe('SlashMenu grouping', () => {
  it('renders category headers and the new page/database commands', () => {
    renderMenu('parent-page');
    expect(screen.getByText('Pages')).toBeTruthy();
    expect(screen.getByText('Basic blocks')).toBeTruthy();
    expect(screen.getByText('Interactive blocks')).toBeTruthy();
    expect(screen.getByText('Form')).toBeTruthy();
    // #5: the page/database insert commands.
    expect(screen.getByText('New page')).toBeTruthy();
    expect(screen.getByText('New database')).toBeTruthy();
    // A basic block is still present.
    expect(screen.getByText('Text')).toBeTruthy();
  });

  it('leaves out what adds a page for whoever can’t add one', () => {
    setPageLinkBridge({canAdd: false} as PageLinkBridge);
    try {
      renderMenu('parent-page', () => {});
      expect(screen.queryByText('New page')).toBeNull();
      expect(screen.queryByText('New database')).toBeNull();
      expect(screen.getByText('Link to page')).toBeTruthy();
    } finally { setPageLinkBridge(null); }
  });

  it('omits the Pages group when there is no host page and no link handler', () => {
    renderMenu(undefined);
    expect(screen.queryByText('Pages')).toBeNull();
    expect(screen.queryByText('New page')).toBeNull();
    expect(screen.getByText('Basic blocks')).toBeTruthy();
  });

  it('offers the link-to-existing commands when a link handler is provided', () => {
    renderMenu(undefined, () => {});
    expect(screen.getByText('Pages')).toBeTruthy();
    expect(screen.getByText('Link to page')).toBeTruthy();
    expect(screen.getByText('Link to database')).toBeTruthy();
  });

  it('renders an icon for each command (#3)', () => {
    const {container} = renderMenu('parent-page');
    const item = container.querySelector('.obe-slash-item');
    expect(item?.querySelector('svg.obe-slash-icon')).toBeTruthy();
    expect(screen.getByText('Canvas').closest('.obe-slash-item')?.querySelector('svg.lucide-pen-tool')).toBeTruthy();
  });
});

it('uses the one travelling fill the other menus have', () => {
  const {container} = renderMenu();
  const fills = container.querySelectorAll('[data-fluid-hover="slash"]');
  expect(fills).toHaveLength(1);
  expect(fills[0].className).toContain(MENU_FILL);
});

// Exercise the production contenteditable → SlashMenu → pendingCaret consumers.
// Native browser traces separately assert the painted focus ring.
it.each(['canvas','slider'])('slash insertion focuses the opted region or non-opted paragraph: %s',type=>{
  registerReactiveBlocks();
  const doc=createDoc([{id:'entry',type:'paragraph'}]);
  const {container}=render(<I18nProvider><BlockEditor doc={doc}/></I18nProvider>);
  const text=container.querySelector<HTMLElement>('[data-block-text="entry"]')!;
  act(()=>text.focus());
  for(const ch of `/${type}`)act(()=>{text.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:ch,bubbles:true,cancelable:true}));});
  const item=screen.getByText(type==='canvas'?'Canvas':'Slider').closest('.obe-slash-item')!;
  fireEvent.mouseDown(item);
  if(type==='canvas'){
    expect(document.activeElement).toBe(screen.getByRole('region',{name:/Canvas/}));
    expect(screen.getByRole('button',{name:'Pen (P)'}).getAttribute('aria-pressed')).toBe('true');
  }else{
    expect(document.activeElement?.hasAttribute('data-block-text')).toBe(true);
    expect(document.activeElement?.getAttribute('data-block-text')).not.toBe('entry');
    const blocks=rootBlocks(doc).toArray();const slider=blocks.findIndex(block=>block.get('type')==='slider');expect(slider).toBeGreaterThanOrEqual(0);expect(document.activeElement?.getAttribute('data-block-text')).toBe(blocks[slider+1].get('id'));
  }
});

function openMenu(top = 520) {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, top, 0, 20));
  const doc = createDoc([{id: 'entry', type: 'paragraph'}]);
  const {container} = render(<BlockEditor doc={doc} />);
  const entry = container.querySelector<HTMLElement>('[data-block-text]')!;
  act(() => entry.focus());
  const input = (data: string | null) => {
    const inputType = data ? 'insertText' : 'insertParagraph';
    fireEvent(document.activeElement!, new InputEvent('beforeinput', {inputType, data, bubbles: true, cancelable: true}));
  };
  input(null);
  input('/');
  const menu = container.querySelector<HTMLElement>('.obe-slash')!;
  expect(menu.dataset.placement).toBe('above');
  const scrollTo = (y: number) => {
    top = y;
    fireEvent.scroll(window);
  };
  return {doc, menu, input, scrollTo};
}

it('tracks the caret when Enter scrolls after slash, until the caret leaves view', () => {
  const {menu, scrollTo} = openMenu(760);
  // Smooth scrolling starts before the new line has reached the viewport.
  scrollTo(740);
  expect(menu.isConnected).toBe(true);
  scrollTo(450);
  expect(menu.isConnected).toBe(true);
  expect(menu.style.top).toBe('140px');
  scrollTo(-30);
  expect(menu.isConnected).toBe(false);
});

it('keeps a filtered menu above until it no longer fits there', () => {
  const {menu, input, scrollTo} = openMenu();
  vi.spyOn(menu, 'offsetHeight', 'get').mockReturnValue(70);
  input('table');
  expect(menu.querySelectorAll('.obe-slash-item')).toHaveLength(1);
  expect(menu.dataset.placement).toBe('above');
  expect(menu.style.top).toBe('444px');
  scrollTo(40);
  expect(menu.dataset.placement).toBe('below');
});

it('closes immediately when a remote edit deletes the open menu’s block', () => {
  const {doc, menu} = openMenu();
  act(() => doc.transact(() => rootBlocks(doc).delete(1, 1), 'remote'));
  expect(menu.isConnected).toBe(false);
});
