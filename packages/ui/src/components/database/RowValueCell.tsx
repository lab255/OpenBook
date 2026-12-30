import type React from 'react';
import {useOptionalData} from '@/data/DataProvider';
import {useReadOnlyHere} from '@/lib/readOnlyHere';
import {PropertyValueCell, type PropertyValueCellProps} from './databaseCells';
import {keepUnsavedCell, UnsavedMark, useUnsavedCell} from './unsavedCells';

/** Changed by a click: nothing in them can be opened, or typed and left. */
const CLICKED: readonly string[] = ['checkbox', 'rating', 'date', 'select', 'status', 'multi_select', 'dependency', 'location', 'verification'];
/** What they hold can be opened. Every button in them changes something. */
const LINKING: readonly string[] = ['relation', 'files'];

/** A row's value, to edit in place where that is possible. */
export const RowValueCell: React.FC<Omit<PropertyValueCellProps, 'controlProps'> & {rowId: string}> = ({rowId, ...props}) => {
  const client = useOptionalData();
  const viewOnly = useReadOnlyHere();
  const unsaved = useUnsavedCell(rowId, props.property.id);
  const {type} = props.property;
  const typed = !CLICKED.includes(type) && !LINKING.includes(type);
  if (!client || (!viewOnly && !unsaved)) return <PropertyValueCell {...props} controlProps={typed ? {'data-cell': ''} : undefined} />;
  // The database can be changed, but this was refused. Leaving the cell tries once more.
  if (!viewOnly) return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1"><PropertyValueCell {...props} value={unsaved!.value} controlProps={typed ? {'data-cell': '', 'aria-invalid': true} : undefined} /></div>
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
