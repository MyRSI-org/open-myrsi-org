// Local ESLint rule: no colour literals in the surface-token layer (v16 Foundation 00).
//
// The design law says every colour resolves through the `--sf-*` tokens in styles/surfaces.css —
// `bg-panel`, `text-ink`, `border-line`, the accent set, and the shared status hues `ok / warn /
// risk / alert / info`. A Tailwind palette class (`bg-slate-800`, `text-sky-400`), a hex or
// rgb()/oklch() value, a `text-white` / `bg-black/40` utility, or a CSS colour keyword in a colour
// position (`fill="white"`, `{ color: 'red' }`, `color: white` inside a style string) is a colour
// that does NOT follow the org accent or the surface it sits on, so it is what this rule reports.
//
// It is a string scan over string literals and template chunks plus a small AST-context check —
// exactly the places a className, an attribute or an inline style gets its value.
//   - a literal built by concatenation or interpolation: `'text-' + hue + '-400'`;
//   - a hue chosen by name and resolved in another file: `accent="amber"` fed to a map of
//     `text-amber-400`-style classes — the receiving component's prop type is the guard there,
//     and the design law says to delete the hue prop when that file is migrated;
//   - a keyword colour outside a colour position (`variant="white"`), which is prose to it.
// Hex that is DATA rather than style — the theme editor's default accent and its
// `placeholder="#0ea5e9"` — is indistinguishable from style; those are disable-with-reason sites
// when views/admin joins the ratchet, like the operator hue is today.
// It is applied per path and ratcheted (see the `v16/colour-literals` block in eslint.config.js):
// a path joins the rule once it is clean, and stays clean from then on.
//
// This is its own rule rather than another `no-restricted-syntax` selector because ESLint does not
// merge rule options across config blocks — a second `no-restricted-syntax` block over
// components/** would REPLACE the VITE_ADMIN_UID guard for every file it matched.

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const SHADE = '50|[1-9]50|[1-9]00';

// `sky-500`, `hover:bg-slate-800/40`, `border-l-violet-400`, `--color-sky-400`: a hue-shade pair
// wherever it is not glued to a preceding word — so a bare map value `{ dot: 'sky-400' }` counts too.
const PALETTE_RE = new RegExp(`(?<![A-Za-z0-9])(?:${PALETTE})-(?:${SHADE})(?![0-9])`, 'g');

// #rrggbb / #rrggbbaa always, `#` or its URL-encoded form `%23` (data-URL SVGs); #rgb / #rgba only
// when it has a hex letter or repeats one digit (#fff, #000, #333) — a bare `#1234` is a ticket
// number, `&#8226;` is an HTML entity.
const HEX_RE = /(?:(?<!&)#|%23)([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9A-Za-z])/g;
const isColourHex = (digits) => digits.length >= 6 || /[a-fA-F]/.test(digits) || /^(.)\1+$/.test(digits);

// rgb(…) / rgba(…) / hsl(…) / oklch(…) / color-mix(…) in any case (CSS is case-insensitive) — a
// colour computed inline instead of read from a token.
const FUNCTION_RE = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(/gi;

// `text-white`, `bg-black/40`, `hover:border-white/10`, `drop-shadow-black`: the surface's ink /
// ghost / line tokens exist precisely so these are never needed on a dark surface.
const WHITE_BLACK_RE = /(?:^|[^A-Za-z0-9_-])((?:[a-z0-9-]+:)*(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|inset-ring|outline|from|to|via|fill|stroke|divide|decoration|(?:inset-|text-|drop-)?shadow|placeholder|accent|caret)-(?:white|black)(?:\/[0-9]{1,3})?)(?![A-Za-z0-9_-])/g;

// The CSS colour keywords (transparent / currentColor are relative, not colours, and stay out).
const NAMED = 'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen';
const NAMED_EXACT_RE = new RegExp(`^(?:${NAMED})$`, 'i');

// A keyword colour where CSS text names a colour property: `color: white`, `border: 1px solid red`,
// `stop-color:black` — inside a style string, cssText, or an SVG attribute string.
const CSS_COLOUR_PROPS = 'color|background(?:-color)?|fill|stroke|stop-color|flood-color|lighting-color|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|caret-color|accent-color|text-decoration-color|column-rule-color';
const DECLARATION_RE = new RegExp(`(?<![A-Za-z0-9-])(?:${CSS_COLOUR_PROPS})\\s*:[^;'"]*?(?<![A-Za-z0-9-])(${NAMED})(?![A-Za-z0-9-])`, 'gi');
// A keyword colour as a gradient stop: `linear-gradient(to right, white, black)` — every stop.
const GRADIENT_RE = /\b(?:linear|radial|conic)-gradient\(([^)]*)/gi;
const NAMED_WORD_RE = new RegExp(`(?<![A-Za-z0-9-])(${NAMED})(?![A-Za-z0-9-])`, 'gi');
// A keyword colour as a Tailwind arbitrary value: `bg-[white]`, `text-[color:black]`.
const ARBITRARY_RE = new RegExp(`-\\[(?:color:)?(${NAMED})\\]`, 'gi');

// Where a whole-string keyword is a colour by position: these JSX attributes and style-object keys.
const COLOUR_ATTRS = new Set(['fill', 'stroke', 'color', 'stopColor', 'floodColor', 'lightingColor', 'stop-color', 'flood-color', 'lighting-color']);
const COLOUR_KEYS = /^(?:color|background|backgroundColor|border(?:Top|Right|Bottom|Left)?Color|outlineColor|fill|stroke|stopColor|floodColor|lightingColor|caretColor|accentColor|textDecorationColor|columnRuleColor)$/;

/** The whitespace-delimited token around a match, so the report names `hover:bg-sky-500/10`, not `sky-500`. */
function tokenAround(text, index, length) {
    let start = index;
    while (start > 0 && !/[\s'"`,;(){}]/.test(text[start - 1])) start--;
    let end = index + length;
    while (end < text.length && !/[\s'"`,;(){}]/.test(text[end])) end++;
    return text.slice(start, end);
}

/** Every colour literal in one string, as `{ token, index }`, in source order. */
export function findColourLiterals(text) {
    if (typeof text !== 'string' || text.length < 3) return [];
    const hits = [];
    for (const m of text.matchAll(PALETTE_RE)) hits.push({ token: tokenAround(text, m.index, m[0].length), index: m.index });
    for (const m of text.matchAll(HEX_RE)) if (isColourHex(m[1])) hits.push({ token: `#${m[1]}`, index: m.index });
    for (const m of text.matchAll(FUNCTION_RE)) hits.push({ token: m[0].slice(0, -1).toLowerCase() + '(…)', index: m.index });
    for (const m of text.matchAll(WHITE_BLACK_RE)) hits.push({ token: m[1], index: m.index + m[0].length - m[1].length });
    for (const re of [DECLARATION_RE, ARBITRARY_RE]) {
        for (const m of text.matchAll(re)) hits.push({ token: m[1].toLowerCase(), index: m.index + m[0].lastIndexOf(m[1]) });
    }
    for (const g of text.matchAll(GRADIENT_RE)) {
        const argsAt = g.index + g[0].length - g[1].length;
        for (const m of g[1].matchAll(NAMED_WORD_RE)) hits.push({ token: m[1].toLowerCase(), index: argsAt + m.index });
    }
    // One report per position: `text-[color:black]` is both a declaration and an arbitrary value.
    const seen = new Set();
    return hits.sort((a, b) => a.index - b.index).filter((h) => !seen.has(h.index) && seen.add(h.index));
}

/** A whole-string CSS colour keyword sitting in a colour position (`fill="white"`, `{ color: 'red' }`). */
export function isKeywordColourInPosition(node) {
    if (typeof node.value !== 'string' || !NAMED_EXACT_RE.test(node.value.trim())) return false;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.type === 'JSXAttribute' && parent.name && COLOUR_ATTRS.has(parent.name.name)) return true;
    if (parent.type === 'JSXExpressionContainer' && parent.parent?.type === 'JSXAttribute' && parent.parent.name && COLOUR_ATTRS.has(parent.parent.name.name)) return true;
    if (parent.type === 'Property' && parent.value === node) {
        const key = parent.key;
        const name = key.type === 'Identifier' ? key.name : typeof key.value === 'string' ? key.value : '';
        return COLOUR_KEYS.test(name);
    }
    return false;
}

export default {
    meta: {
        type: 'problem',
        docs: {
            description: 'Colours resolve through the surface token layer (styles/surfaces.css), never a palette class, hex, rgb(), white/black or keyword literal — v16 Foundation 00.',
        },
        schema: [],
        messages: {
            literal: "Colour literal '{{token}}' — use the token layer instead (bg-panel / text-ink / border-line, the accent set, or ok / warn / risk / alert / info; see styles/surfaces.css). v16 Foundation 00 admits no new colour literal: design_handoff_v16/foundations/00-design-law.md.",
        },
    },
    create(context) {
        const report = (node, text) => {
            for (const { token } of findColourLiterals(text)) {
                context.report({ node, messageId: 'literal', data: { token } });
            }
        };
        return {
            Literal(node) {
                if (typeof node.value !== 'string') return;
                if (isKeywordColourInPosition(node)) {
                    context.report({ node, messageId: 'literal', data: { token: node.value.trim().toLowerCase() } });
                    return;
                }
                report(node, node.value);
            },
            TemplateElement(node) {
                report(node, node.value.cooked ?? node.value.raw);
            },
        };
    },
};
