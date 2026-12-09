import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import ts from 'typescript';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const files={ConnectedPageDocument:'screens/ConnectedPageDocument.tsx',BlockPageDocument:'screens/BlockPageDocument.tsx',model:'blockeditor/model.ts',richtext:'blockeditor/richtext.ts',saver:'blockeditor/saver.ts'};
/** Execute the pinned pre-upgrade components/model/saver; never ship this loader. */
export function revisionMainClient(){return {name:'revision-main-client',enforce:'pre',
  resolveId(id){if(id.startsWith('virtual:revision-main-ui-'))return '\0'+id;},
  load(id){
    const key=id.replace(/^\0virtual:revision-main-ui-/,'');if(!files[key])return;
    const path='packages/ui/src/'+files[key];
    let source=execFileSync('git',['show',`a99c1acbf0a8d1f6a4031e47410494e11d35c210:${path}`],{cwd:root,encoding:'utf8'});
    source=source.replace(/from '([^']+)'/g,(all,spec)=>{
      if(spec==='@/blockeditor/model')return "from 'virtual:revision-main-ui-model'";
      if(spec==='@/blockeditor/saver')return "from 'virtual:revision-main-ui-saver'";
      if(key==='ConnectedPageDocument' && spec==='./BlockPageDocument')return "from 'virtual:revision-main-ui-BlockPageDocument'";
      return spec.startsWith('.')?`from '${resolve(dirname(resolve(root,path)),spec)}'`:all;
    });
    return ts.transpileModule(source,{fileName:files[key],compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  },
};}
