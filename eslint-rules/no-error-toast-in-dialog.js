// Local ESLint rule: a dialog says its own failure.
//
// The toast stack sits in the normal layer: while a kit Modal (a native <dialog> in the top layer) is open, the stack is under
// its backdrop, inert, its clocks held. So a failure raised as an error toast by a dialog that stays open is a press that
// seems to do nothing. A dialog says it inside itself: a field's own `error`, or the Modal's `refusal` line in the server's
// words (`refusalWords`), cleared on the next try. A toast is for after a close.
//
// What it reports: an `addToast(...)` call (bare or as a member, `notify.addToast(...)`) that carries `variant: 'error'`,
// written inside a component whose rendered root is the kit `<Modal>`: its return (or an arrow's body) is a `<Modal>` element,
// `cond && <Modal>`, either branch of `cond ? <Modal> : ...`, or a fragment with a `<Modal>` among its direct children. The
// component's nested callbacks (the submit, its catch) count as inside it. A page that mounts a dialog in its own tree is
// held to it for what the dialog runs: a handler written inline on the `<Modal>` or anything inside it (its `onSubmit`, a
// footer button's `onClick`), a function such a handler names (`onSubmit={submit}`, through `useCallback`), and a function an
// inline handler calls (`onClick={() => void send()}`). The page's own toasts, raised from outside the dialog, are its business.
//
// A failure toasted after the dialog has closed (the act closes it first, then fails) is a page's toast: say so on the line,
// `// eslint-disable-next-line myrsi/no-error-toast-in-dialog -- <why the dialog has closed>`.

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** The JSX element's name is the kit Modal. */
function isModalElement(node) {
    return node?.type === 'JSXElement' && node.openingElement.name.type === 'JSXIdentifier' && node.openingElement.name.name === 'Modal';
}

/** A returned expression whose root is a `<Modal>`. */
function rendersModalRoot(node) {
    if (!node) return false;
    switch (node.type) {
        case 'JSXElement':
            return isModalElement(node);
        case 'JSXFragment':
            return node.children.some((child) => isModalElement(child)
                || (child.type === 'JSXExpressionContainer' && rendersModalRoot(child.expression)));
        case 'LogicalExpression':
            return rendersModalRoot(node.right);
        case 'ConditionalExpression':
            return rendersModalRoot(node.consequent) || rendersModalRoot(node.alternate);
        case 'ParenthesizedExpression':
        case 'TSAsExpression':
        case 'TSNonNullExpression':
            return rendersModalRoot(node.expression);
        default:
            return false;
    }
}

/** `addToast(...)` or `x.addToast(...)`. */
function isAddToast(callee) {
    if (callee.type === 'Identifier') return callee.name === 'addToast';
    return callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier' && callee.property.name === 'addToast';
}

/** One of the call's arguments is an object literal with `variant: 'error'`. */
function carriesErrorVariant(args) {
    return args.some((arg) => arg.type === 'ObjectExpression' && arg.properties.some((p) => p.type === 'Property'
        && !p.computed
        && ((p.key.type === 'Identifier' && p.key.name === 'variant') || (p.key.type === 'Literal' && p.key.value === 'variant'))
        && p.value.type === 'Literal' && p.value.value === 'error'));
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
    meta: {
        type: 'problem',
        docs: { description: 'A kit Modal says its failure in its `refusal` line (or a field\'s error), never in an error toast under its backdrop.' },
        schema: [],
        messages: {
            toastInDialog: "This dialog is open: say the failure in the Modal's `refusal` (the server's words, refusalWords) or a field's error, not an error toast under its backdrop. A toast is for after the dialog closes.",
        },
    },
    create(context) {
        /** Functions whose rendered root is a <Modal>. */
        const dialogs = new Set();
        /** Error-toast calls with the functions around them. */
        const calls = [];
        const sourceCode = context.sourceCode ?? context.getSourceCode();

        /** The function a name in scope stands for: a declaration, `const f = () => ...`, or `const f = useCallback(() => ...)`. */
        const functionNamed = (identifier) => {
            let scope = sourceCode.getScope(identifier);
            for (; scope; scope = scope.upper) {
                const variable = scope.set.get(identifier.name);
                if (!variable) continue;
                for (const def of variable.defs) {
                    if (def.node.type === 'FunctionDeclaration') return def.node;
                    if (def.node.type === 'VariableDeclarator' && def.node.init) {
                        const init = def.node.init;
                        if (FUNCTION_TYPES.has(init.type)) return init;
                        if (init.type === 'CallExpression' && init.arguments[0] && FUNCTION_TYPES.has(init.arguments[0].type)) return init.arguments[0];
                    }
                }
                return null;
            }
            return null;
        };

        /** The calls of named functions an inline handler makes, one level down (its own body, not nested functions). */
        const namedCallsIn = (fn) => {
            const found = [];
            const visit = (node) => {
                if (!node || typeof node.type !== 'string') return;
                if (node !== fn && FUNCTION_TYPES.has(node.type)) return;
                if (node.type === 'CallExpression' && node.callee.type === 'Identifier') found.push(node.callee);
                for (const key of Object.keys(node)) {
                    if (key === 'parent') continue;
                    const child = node[key];
                    if (Array.isArray(child)) child.forEach(visit);
                    else if (child && typeof child.type === 'string') visit(child);
                }
            };
            visit(fn.body);
            return found;
        };

        /** The attribute sits on the kit Modal or on an element inside it (its footer's buttons included). */
        const insideModal = (node) => {
            for (let at = node.parent; at; at = at.parent) {
                if (isModalElement(at)) return true;
                if (FUNCTION_TYPES.has(at.type) && !isInlineHandler(at)) return false;
            }
            return false;
        };
        const isInlineHandler = (fn) => fn.parent?.type === 'JSXExpressionContainer' && fn.parent.parent?.type === 'JSXAttribute';

        const enclosingFunction = (node) => {
            for (let at = node.parent; at; at = at.parent) if (FUNCTION_TYPES.has(at.type)) return at;
            return null;
        };

        return {
            ReturnStatement(node) {
                if (!rendersModalRoot(node.argument)) return;
                const fn = enclosingFunction(node);
                if (fn) dialogs.add(fn);
            },
            ArrowFunctionExpression(node) {
                if (node.body.type !== 'BlockStatement' && rendersModalRoot(node.body)) dialogs.add(node);
            },
            JSXAttribute(node) {
                const value = node.value;
                if (value?.type !== 'JSXExpressionContainer' || !insideModal(node)) return;
                const expr = value.expression;
                if (FUNCTION_TYPES.has(expr.type)) {
                    dialogs.add(expr);
                    for (const callee of namedCallsIn(expr)) {
                        const named = functionNamed(callee);
                        if (named) dialogs.add(named);
                    }
                } else if (expr.type === 'Identifier') {
                    const named = functionNamed(expr);
                    if (named) dialogs.add(named);
                }
            },
            CallExpression(node) {
                if (!isAddToast(node.callee) || !carriesErrorVariant(node.arguments)) return;
                const around = [];
                for (let at = node.parent; at; at = at.parent) if (FUNCTION_TYPES.has(at.type)) around.push(at);
                calls.push({ node, around });
            },
            'Program:exit'() {
                for (const { node, around } of calls) {
                    if (around.some((fn) => dialogs.has(fn))) context.report({ node, messageId: 'toastInDialog' });
                }
            },
        };
    },
};

export default rule;
