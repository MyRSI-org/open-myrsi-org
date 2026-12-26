import { Node, mergeAttributes } from '@tiptap/core';

// Callout (notice box) node for the blog/News editor. The variant is constrained
// to a fixed enum → fixed CSS class both here (renderHTML) and in the server-side
// emitter (lib/tiptapValidate.ts emitNode), so a stored variant can never inject
// markup. Mirrors the IframeExtension pattern.

const VARIANTS = ['info', 'success', 'warning', 'danger'];

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        callout: {
            setCallout: (attrs?: { variant?: string }) => ReturnType;
            toggleCallout: (attrs?: { variant?: string }) => ReturnType;
            unsetCallout: () => ReturnType;
        };
    }
}

export const CalloutExtension = Node.create({
    name: 'callout',
    group: 'block',
    content: 'block+',
    defining: true,

    addAttributes() {
        return {
            variant: {
                default: 'info',
                parseHTML: (el: HTMLElement) => el.getAttribute('data-variant') || 'info',
                renderHTML: (attrs: { variant?: string }) => ({ 'data-variant': attrs.variant || 'info' }),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div.callout' }];
    },

    renderHTML({ HTMLAttributes }) {
        const raw = HTMLAttributes['data-variant'];
        const variant = VARIANTS.includes(raw) ? raw : 'info';
        return ['div', mergeAttributes({ class: `callout callout-${variant}`, 'data-variant': variant }), 0];
    },

    addCommands() {
        return {
            setCallout: (attrs) => ({ commands }) => commands.wrapIn(this.name, attrs),
            toggleCallout: (attrs) => ({ commands }) => commands.toggleWrap(this.name, attrs),
            unsetCallout: () => ({ commands }) => commands.lift(this.name),
        };
    },
});

export default CalloutExtension;
