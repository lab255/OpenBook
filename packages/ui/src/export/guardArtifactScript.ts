import {parse, type Token} from 'acorn';

// Keep the guard outside the artifact's lexical scope. In particular, even
// function declarations must never be instantiated in the outer document.
export const SCRIPT_PREFIX = `(() => {
  if (!this || this.location.href !== 'about:srcdoc' || this.origin !== 'null' || this.parent === this) return;
  try { void this.parent.document; return; }
  catch (error) { if (error.name !== 'SecurityError') return; }
  const note = this.document.querySelector('meta[data-ob-artifact]');
  if (!note || this.document.querySelector('meta[data-ob-export]')) return;
  this.document.addEventListener('securitypolicyviolation', event => {
    if (!note.isConnected || event.effectiveDirective.startsWith('style-')) return;
    const label = this.document.createElement('p');
    label.setAttribute('role', 'status');
    label.textContent = note.getAttribute('data-ob-artifact');
    this.document.documentElement.replaceChildren(label);
  });
  (function () {
`;
export const SCRIPT_SUFFIX = '\n  }).call(this);\n})();';

// This is a compatibility check. CSP and the opaque sandbox enforce security.
// Use tokens so a comment or a quoted example is not mistaken for an API call.
const unsupported = new Set(['eval', 'Function', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'Worker']);

export function guardArtifactScript(text: string): string | null {
  const source = text.replace(/\r\n?/g, '\n');
  if (/<!--|-->|<\/script|<script|\0/i.test(source)) return null;
  const options = {ecmaVersion: 'latest', sourceType: 'script', allowHashBang: false} as const;
  try {
    const tokens: Token[] = [];
    parse(source, {...options, onToken: tokens});
    if (tokens.some((token, i) => token.type.label === 'import' ||
      (unsupported.has(source.slice(token.start, token.end)) && tokens[i + 1]?.type.label === '('))) return null;
    const wrapped = SCRIPT_PREFIX + source + SCRIPT_SUFFIX;
    // Parse a second time in the actual function context. Require one IIFE
    // with the inner body ending exactly at our closing brace.
    const program = parse(wrapped, options);
    const [statement] = program.body;
    if (program.body.length !== 1 || statement.type !== 'ExpressionStatement' ||
      statement.expression.type !== 'CallExpression' || statement.expression.callee.type !== 'ArrowFunctionExpression') return null;
    const outer = statement.expression.callee.body;
    if (outer.type !== 'BlockStatement' || outer.body.length !== 6) return null;
    const call = outer.body[outer.body.length - 1];
    if (call.type !== 'ExpressionStatement' || call.expression.type !== 'CallExpression' ||
        call.expression.callee.type !== 'MemberExpression') return null;
    const inner = call.expression.callee.object;
    if (inner.type !== 'FunctionExpression' || inner.body.end !== wrapped.lastIndexOf('}).call(this)') + 1) return null;
    return wrapped;
  } catch {
    return null;
  }
}
