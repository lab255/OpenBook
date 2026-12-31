import React, {useCallback, useLayoutEffect, useRef} from 'react';
import type {DatabasePropertyType} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';
import {useReadOnlyHere} from '@/lib/readOnlyHere';
import {PropertyValueCell, type PropertyValueCellProps} from './databaseCells';
import {keepUnsavedCell, UnsavedMark, useKeptValue, useUnsavedCell} from './unsavedCells';

/** Changed by a click: nothing in them can be opened, or typed and left. */
const CLICKED: readonly string[] = ['checkbox', 'rating', 'date', 'select', 'status', 'multi_select', 'dependency', 'location', 'verification'];
/** What they hold can be opened. Every button in them changes something. */
const LINKING: readonly string[] = ['relation', 'files'];

/** Cells with a button at their end, to add something or to open what they hold. */
export const hasPinnedButton = (type: DatabasePropertyType): boolean =>
  ['relation', 'dependency', 'files', 'multi_select', 'url', 'email', 'phone'].includes(type);

/** What a field that is typed in saves when it is left. */
const typedValue = (type: DatabasePropertyType, text: string): unknown =>
  type === 'number' ? (text === '' ? null : Number(text)) : ['person', 'url', 'email', 'phone'].includes(type) ? text.trim() || null : text;

/** A field goes on showing what was typed in it. So it is told when the value is another one, and
 *  saves what is in it when it is taken away: React reports no blur then. */
function useTypedField(type: DatabasePropertyType, value: unknown, onChange: ((value: unknown) => void) | undefined): (field: HTMLInputElement | null) => void {
  const text = value == null ? '' : String(value);
  const now = useRef({field: null as HTMLInputElement | null, shown: text, type, onChange});
  useLayoutEffect(() => {
    const {field, shown} = now.current;
    // What is being typed stays.
    if (field && text !== shown && (document.activeElement !== field || field.value === shown)) field.value = text;
    Object.assign(now.current, {shown: text, type, onChange});
  });
  return useCallback((field: HTMLInputElement | null) => {
    const {field: before, shown, type: of, onChange: save} = now.current;
    now.current.field = field;
    if (!field && before && document.activeElement === before && before.value !== shown) save?.(typedValue(of, before.value));
  }, []);
}

/** A row's value, to edit in place where that is possible. */
export const RowValueCell: React.FC<Omit<PropertyValueCellProps, 'controlProps'> & {rowId: string}> = ({rowId, ...props}) => {
  const client = useOptionalData();
  const viewOnly = useReadOnlyHere();
  const unsaved = useUnsavedCell(rowId, props.property.id);
  const kept = useKeptValue(rowId, props.property.id);
  const {type} = props.property;
  const typed = !CLICKED.includes(type) && !LINKING.includes(type);
  const ref = useTypedField(type, unsaved ? unsaved.value : props.value, viewOnly ? undefined : props.onChange);
  const field = {'data-cell': '', ref} as PropertyValueCellProps['controlProps'];
  if (!client || (!viewOnly && !unsaved)) return <PropertyValueCell {...props} controlProps={typed ? {...field, 'aria-invalid': kept || undefined} : undefined} />;
  // The database can be changed, but this was refused. Leaving the cell tries once more.
  if (!viewOnly) return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1"><PropertyValueCell {...props} value={unsaved!.value} controlProps={typed ? {...field, 'aria-invalid': true} : undefined} /></div>
      <UnsavedMark why={unsaved!.why} />
    </div>
  );
  const cell = (
    <PropertyValueCell
      {...props}
      value={unsaved ? unsaved.value : props.value}
      // What was typed before and is left now.
      onChange={(value) => keepUnsavedCell(client, rowId, props.property.id, props.value, value)}
      // NetworkViewBar marks what was typed here and not left yet.
      controlProps={typed ? {'data-cell': '', readOnly: true, 'aria-invalid': unsaved ? true : undefined} : undefined}
    />
  );
  const still = typed ? cell : CLICKED.includes(type) ? <div inert>{cell}</div> : <div className="ob-cell-still">{cell}</div>;
  return unsaved ? <div className="flex items-center"><div className="min-w-0 flex-1">{still}</div><UnsavedMark why={unsaved.why} /></div> : still;
};
