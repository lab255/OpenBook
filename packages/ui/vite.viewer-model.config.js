import {mergeConfig} from 'vite';
import base from './vite.config.js';
import {viewerProjection} from './scripts/viewerProjection.mjs';
export default mergeConfig(base, {
  plugins: [viewerProjection()],
  define: {__OB_SAFE_EXPORT_VIEWER__: 'true'},
  test: {include: [
    'src/blockeditor/__tests__/togglelist.test.tsx',
    'src/blockeditor/__tests__/tableSpans.test.ts',
    'src/blockeditor/__tests__/tableOrder.test.ts',
    'src/blockeditor/__tests__/listMarkers.test.ts',
    'src/blockeditor/__tests__/tableColours.test.ts',
    'src/blockeditor/__tests__/tableColumnWidths.test.ts',
    'src/blockeditor/__tests__/tablePaste.test.ts',
    'src/blockeditor/__tests__/tableOpParity.test.ts',
    'src/blockeditor/__tests__/meetingSummaryBlocks.test.ts',
    'src/components/ui/__tests__/viewerMenus.test.tsx',
  ]},
});
