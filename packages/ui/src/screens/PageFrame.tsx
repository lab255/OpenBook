import React from 'react';
import {DATABASE_PAGE_COLUMN, DATABASE_PAGE_TEXT} from './page-app-classes';
import {cn} from '@/lib/utils';

export const pageColumnClass = (fullWidth: boolean, hasDatabase: boolean): string => cn(
  'mx-auto w-full',
  // eslint-disable-next-line tailwind/no-arbitrary-spacing -- BB-6: the gutter reserve is a pane-scoped CSS variable zeroed for read-only and coarse-pointer surfaces.
  fullWidth ? (hasDatabase ? DATABASE_PAGE_COLUMN : 'max-w-none px-[var(--obe-gutter-room)]') : 'max-w-content',
);

/** Where everything on a page goes. A new page uses it before the library has the page, so that
 *  nothing moves when the page takes over. */
export const PageFrame: React.FC<Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  columnClass: string;
  hasDatabase: boolean;
  cover?: React.ReactNode;
  /** The controls above the title, which show on hover. */
  tools: React.ReactNode;
  title: React.ReactNode;
  /** Between title and text. */
  notice?: React.ReactNode;
  textRef?: React.Ref<HTMLDivElement>;
  text: React.ReactNode;
}> = ({columnClass, hasDatabase, cover, tools, title, notice, textRef, text, children, className, ...props}) => (
  <div {...props} className={cn('obe-editor-pane w-full pb-40', className)}>
    {/* The cover + title region. Hovering it reveals the header controls
        (customise / owner / verification / backlinks) — Notion-style — so they
        stay out of the way while reading the body below. */}
    <div className="group/pagehead">
      {cover}
      <div className="px-6 pt-6 md:px-10">
        <div className={columnClass}>
          {/* The cover-area controls (hover-revealed) sit left; the live
              "who's here" presence stack stays right, always visible. The
              controls take the slack (flex-1 min-w-0) so their own internal
              right-alignment ("Add cover" ml-auto) still works. */}
          <div className="flex items-start gap-2">{tools}</div>
          {title}
        </div>
      </div>
    </div>
    <div className="px-6 md:px-10">
      <div className={columnClass}>
        {notice}
        <div ref={textRef} className={cn(hasDatabase ? DATABASE_PAGE_TEXT : 'min-h-[40vh] pt-2', 'obe-editor-wrap relative')}>{text}</div>
        {children}
      </div>
    </div>
  </div>
);
