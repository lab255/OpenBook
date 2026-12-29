import type React from 'react';
import {useNetworkViewOnly} from '@/lib/networkView';
import {PropertyValueCell, type PropertyValueCellProps} from './databaseCells';

/** Changed by a click, with nothing typed that could be lost. */
const CLICKED: readonly string[] = ['checkbox', 'rating', 'date', 'select', 'status', 'multi_select', 'dependency', 'location', 'verification'];
/** These also open something that can be viewed. */
const LINKING: readonly string[] = ['relation', 'files'];

/** A row's value, to edit in place unless the library is view only. */
export const RowValueCell: React.FC<Omit<PropertyValueCellProps, 'controlProps'>> = (props) => {
  const viewOnly = useNetworkViewOnly();
  const {type} = props.property;
  if (LINKING.includes(type)) return <PropertyValueCell {...props} />;
  if (CLICKED.includes(type)) return viewOnly ? <div inert><PropertyValueCell {...props} /></div> : <PropertyValueCell {...props} />;
  // NetworkViewBar marks what was typed here and not saved.
  return <PropertyValueCell {...props} controlProps={{'data-cell': '', readOnly: viewOnly}} />;
};
