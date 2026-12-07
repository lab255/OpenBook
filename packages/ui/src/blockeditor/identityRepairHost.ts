import {createContext,useContext,useEffect} from 'react';
import type * as Y from 'yjs';
import {setIdentityRepairWritable} from './model';

/** Standalone editable hosts may save; the app supplies its resolved permission. */
export const IdentityRepairPermission = /* @__PURE__ */ createContext(true);
const writers = new WeakMap<Y.Doc, Set<object>>();
/** Only mounted BlockEditor surfaces acquire this lease. Present/History do not. */
export function useIdentityRepairWriter(doc:Y.Doc,editable:boolean):void {
  const allowed=useContext(IdentityRepairPermission);
  useEffect(()=>{
    if(!editable||!allowed)return;
    const token={};const active=writers.get(doc)??new Set<object>();active.add(token);writers.set(doc,active);
    setIdentityRepairWritable(doc,true);
    return ()=>{active.delete(token);if(!active.size){writers.delete(doc);setIdentityRepairWritable(doc,false);}};
  },[doc,editable,allowed]);
}
