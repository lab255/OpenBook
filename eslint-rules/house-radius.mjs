// Tailwind's bare rounded and rounded-sm both resolve to 4px here.
// Full rounding covers pills and avatars. Joined edges can be square and
// focus rings can inherit the control's contour.
const allowed = new Set(['[4px]', 'md', 'lg', 'xl', 'none', 'full', '[inherit]', '[6px]', '[8px]', '[12px]', '[50%]']);
const rounded = /(?:^|:)!?rounded(?:-(?:[tblrse]|[tb][lr]|[se][se]))?(?:-([^!\s]+))?!?$/;
const inline = /^(?:0|6|8|12|999|9999)(?:px)?$|^(?:50%|inherit|var\(--radius-(?:md|lg|xl)\))$/;

function viewerOnly(node) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (parent.type === 'VariableDeclarator' && parent.id.name === 'VIEWER_ROWS') return true;
    if (parent.type === 'ConditionalExpression' && parent.consequent === child
      && parent.test.name === '__OB_SAFE_EXPORT_VIEWER__') return true;
  }
  return false;
}

export const houseRadius = {
  meta: {
    type: 'suggestion', schema: [],
    messages: {radius: 'Replace {{value}} with rounded-[4px] for small or nested marks, rounded-md for controls 24px and taller, rounded-lg for menus and toasts, rounded-xl for dialogs.'},
  },
  create(context) {
    function report(node, value) {
      if (!viewerOnly(node)) context.report({node, messageId: 'radius', data: {value}});
    }
    function check(node, value) {
      if (!value.includes('rounded')) return;
      for (const token of value.split(/\s+/)) {
        const match = rounded.exec(token);
        if (match && !allowed.has(match[1])) report(node, token);
      }
    }
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.raw);
      },
      Property(node) {
        if (!/^border(?:TopLeft|TopRight|BottomLeft|BottomRight)?Radius$/.test(node.key.name ?? node.key.value)) return;
        if (node.value.type === 'Literal' && !inline.test(node.value.value)) report(node, node.value.value);
      },
    };
  },
};
