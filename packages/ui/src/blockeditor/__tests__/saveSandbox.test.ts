import {expect, test, vi} from 'vitest';
import {QuickJSEvaluator} from '../kit/sandbox/quickjsVm';
import {createDoc} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';

test('only a page that computes needs the sandbox, and a failed load is tried again', async () => {
  const load = vi.spyOn(QuickJSEvaluator, 'create').mockRejectedValueOnce(new Error('server away'));
  const base = {editorjs: {blocks: []}, values: [], names: []};
  await projectBlockPageSnapshot(createDoc([{id: 'a', type: 'paragraph', text: 'words'}, {id: 'n', type: 'number', props: {name: 'n', value: 4}}]), base);
  expect(load).not.toHaveBeenCalled();
  const computing = createDoc([{id: 'f', type: 'formula', props: {source: '1 + 1'}}]);
  await expect(projectBlockPageSnapshot(computing, base)).rejects.toThrow('server away');
  expect((await projectBlockPageSnapshot(computing, base)).values).toEqual([['f', 2]]);
});
