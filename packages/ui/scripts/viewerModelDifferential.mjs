import {viewerProjection} from './viewerProjection.mjs';
/** Test-only import query: execute the same specialization as the viewer build. */
export function viewerModelDifferential() {
  return {name: 'viewer-model-differential', enforce: 'pre', transform(code, id) {
    if (!id.endsWith('/blockeditor/model.ts?c1-viewer')) return;
    const folded = viewerProjection().transform(code, id.split('?')[0]);
    return {code: (folded?.code ?? code).replaceAll('__OB_SAFE_EXPORT_VIEWER__', 'true') + '\nexport const c1ViewerFolded = true;', map: null};
  }};
}
