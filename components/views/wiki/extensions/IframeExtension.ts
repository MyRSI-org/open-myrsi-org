import { Node, mergeAttributes } from '@tiptap/core';
// Shared with the server-side sanitizer (lib/tiptapValidate.ts) so the editor
// and the write boundary enforce the SAME embed allowlist.
import { EMBED_SANDBOX, isAllowedIframeSrc, normalizeEmbedSrc } from '../../../../lib/embedHosts';
import { embedLength } from '../../../../lib/tiptapDrawn';

export interface IframeOptions {
    allowFullscreen: boolean;
    HTMLAttributes: Record<string, any>;
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        iframe: {
            setIframe: (options: { src: string; width?: string; height?: string }) => ReturnType;
        };
    }
}

export const IframeExtension = Node.create<IframeOptions>({
    name: 'iframe',

    group: 'block',

    atom: true,

    addOptions() {
        return {
            allowFullscreen: true,
            HTMLAttributes: {
                class: 'wiki-iframe-wrapper',
            },
        };
    },

    addAttributes() {
        return {
            src: { default: null },
            width: { default: '100%' },
            height: { default: '400px' },
        };
    },

    parseHTML() {
        return [{ tag: 'iframe' }];
    },

    renderHTML({ HTMLAttributes }) {
        // Mirror the server-side write boundary: a stored /watch URL is framed as a
        // blank box by YouTube, so normalise it here too rather than render a dead embed.
        const src = normalizeEmbedSrc(HTMLAttributes.src) ?? HTMLAttributes.src;
        if (!isAllowedIframeSrc(src)) {
            return ['div', { class: 'wiki-iframe-blocked' }, 'Embed blocked: URL not in the allowed sources list.'];
        }

        // The size goes into a style attribute, so it is held to its shape here too: a document saved before the write
        // boundary held it (or one that never passed it) draws at the default instead.
        const width = embedLength('width', HTMLAttributes.width) ?? '100%';
        const height = embedLength('height', HTMLAttributes.height) ?? '400px';
        return [
            'div',
            mergeAttributes(this.options.HTMLAttributes),
            [
                'iframe',
                mergeAttributes(HTMLAttributes, {
                    src,
                    width,
                    height,
                    sandbox: EMBED_SANDBOX,
                    referrerpolicy: 'no-referrer',
                    allowfullscreen: this.options.allowFullscreen,
                    style: `width: ${width}; height: ${height}; border: 1px solid var(--sf-line); border-radius: 0.5rem;`,
                }),
            ],
        ];
    },

    addCommands() {
        return {
            setIframe:
                (options) =>
                ({ commands }) => {
                    // Accept a YouTube share link and store the canonical embed URL, so
                    // what the editor shows is what the write boundary will keep.
                    const src = normalizeEmbedSrc(options.src) ?? options.src;
                    if (!isAllowedIframeSrc(src)) {
                        console.warn('Iframe blocked: URL not in allowed sources list:', options.src);
                        return false;
                    }
                    return commands.insertContent({
                        type: this.name,
                        attrs: { ...options, src },
                    });
                },
        };
    },
});

export default IframeExtension;
