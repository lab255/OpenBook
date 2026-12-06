import ts from 'typescript';

/** Specialize the model's editor/viewer branches before bundling. Rolldown folds
 * the flag but retains otherwise-empty lexical scopes (24 emitted bytes). The
 * exported snapshot already has unique identities, so the viewer keeps exactly
 * the original raw-reader function bodies, without editor repair dependencies.
 * This only folds an entire function body consisting of this one explicit flag. */
export function viewerProjection() {
  return {
    name: 'openbook-viewer-projection',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/blockeditor\/(model\.ts|listMarkers\.ts|TextBlockView\.tsx|BlockEditor\.tsx)$/.test(id)) return;
      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, id.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const edits = [];
      for (const node of source.statements) {
        if (!ts.isFunctionDeclaration(node) || node.body?.statements.length !== 1) continue;
        const branch = node.body.statements[0];
        if (!ts.isIfStatement(branch) || branch.expression.getText(source) !== '__OB_SAFE_EXPORT_VIEWER__' || !branch.elseStatement || !ts.isBlock(branch.thenStatement)) continue;
        edits.push({start: node.body.getStart(source), end: node.body.end, body: branch.thenStatement.getText(source)});
      }
      for (const edit of edits.reverse()) code = code.slice(0, edit.start) + edit.body + code.slice(edit.end);
      return edits.length ? {code, map: null} : undefined;
    },
  };
}
