// The raw control's ratchet. A text control is the kit's: `Field` with `TextInput`, `Select` or `TextArea`. Two counts
// per file of the client tree, outside the kit, may only go down: the raw text controls (a JSX `<input>` that takes
// text, a `<select>`, a `<textarea>`), and the local input recipes (a `const INPUT = '…'` and its kin, the class string
// a raw control is painted with). A file not in a ledger counts 0. An input the kit draws no text part for is not
// counted: a checkbox, a radio, a file picker, a range, a hidden or colour input, a button. A count that falls is never
// a failure; UI_RATCHET_FREEZE=1 writes today's census.

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { censusOf, freezing, overLedger, readLedger, writeLedger, type Census } from './helpers/uiRatchet';

export const KIT_DIR = 'components/shared/ui/surface/';

const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'range', 'hidden', 'color', 'submit', 'button', 'reset', 'image']);
const RAW_TAGS = new Set(['input', 'select', 'textarea']);

const parse = (src: string, file: string): ts.SourceFile =>
    ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** The `type` attribute's literal value, or null when it is absent or not a literal (counted as text). */
function literalType(attrs: ts.JsxAttributes): string | null {
    for (const prop of attrs.properties) {
        if (!ts.isJsxAttribute(prop) || prop.name.getText() !== 'type' || !prop.initializer) continue;
        if (ts.isStringLiteral(prop.initializer)) return prop.initializer.text;
        if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression && ts.isStringLiteralLike(prop.initializer.expression)) {
            return prop.initializer.expression.text;
        }
        return null;
    }
    return null;
}

/** Raw text controls in a source: JSX elements, never the word in a comment or a string. */
export function rawControls(src: string, file = 'source.tsx'): number {
    if (!file.endsWith('.tsx')) return 0;
    let n = 0;
    const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText();
            if (RAW_TAGS.has(tag)) {
                const type = tag === 'input' ? literalType(node.attributes) : null;
                if (!(type && NOT_TEXT.has(type.toLowerCase()))) n++;
            }
        }
        ts.forEachChild(node, visit);
    };
    const sf = parse(src, file);
    ts.forEachChild(sf, visit);
    return n;
}

// INPUT, INPUT_MONO, RECORD_SELECT, NAME_INPUT, FIELD, inputClass and their kin; never a label's class (FIELD_LABEL).
const RECIPE_NAME = /^(?:[A-Z0-9]+_)*(?:INPUT|SELECT|TEXTAREA|FIELD)$|^(?:[A-Z0-9]+_)*(?:INPUT|SELECT|TEXTAREA)(?:_[A-Z0-9]+)+$|^(?:input|select|textarea|field)(?:Cls|Class|ClassName|Classes)$/;

/** Local input recipes: a `const` of one of those names given a string, a template or a class join. */
export function inputRecipes(src: string, file = 'source.tsx'): number {
    let n = 0;
    const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && RECIPE_NAME.test(node.name.text) && node.initializer) {
            const init = node.initializer;
            if (ts.isStringLiteralLike(init) || ts.isTemplateExpression(init) || ts.isCallExpression(init)) n++;
        }
        ts.forEachChild(node, visit);
    };
    ts.forEachChild(parse(src, file), visit);
    return n;
}

const outsideKit = (file: string): boolean => !file.startsWith(KIT_DIR);

describe('the raw control ratchet: per-file counts only go down', () => {
    const controls = censusOf(rawControls, outsideKit);
    const recipes = censusOf(inputRecipes, outsideKit);
    if (freezing()) {
        writeLedger('rawControl', controls);
        writeLedger('inputRecipe', recipes);
    }

    it('no file outside the kit draws more raw text controls than frozen, and a file not in the ledger draws none', () => {
        expect(overLedger(controls, readLedger<Census>('rawControl'), 'raw text controls')).toEqual([]);
    });

    it('no file outside the kit holds more local input recipes than frozen, and a file not in the ledger holds none', () => {
        expect(overLedger(recipes, readLedger<Census>('inputRecipe'), 'local input recipes')).toEqual([]);
    });

    it('the kit itself is not counted', () => {
        const ledgers = [readLedger<Census>('rawControl'), readLedger<Census>('inputRecipe')];
        expect(ledgers.flatMap((l) => Object.keys(l)).filter((file) => file.startsWith(KIT_DIR))).toEqual([]);
    });
});

describe('what the raw control ratchet counts', () => {
    it('a text input, a select and a text area are raw; the kit parts are not', () => {
        expect(rawControls('<input value={v} onChange={f} />')).toBe(1);
        expect(rawControls('<input type="email" />')).toBe(1);
        expect(rawControls("<input type={'number'} />")).toBe(1);
        expect(rawControls('<input type={kind} />')).toBe(1);
        expect(rawControls('<select value={v}><option>a</option></select>')).toBe(1);
        expect(rawControls('<textarea rows={3} />')).toBe(1);
        expect(rawControls('<><TextInput /><Select><option /></Select><TextArea /></>')).toBe(0);
    });

    it('an input the kit draws no text part for is not counted', () => {
        expect(rawControls('<input type="checkbox" />')).toBe(0);
        expect(rawControls('<input type="file" className="hidden" />')).toBe(0);
        expect(rawControls('<input type="range" min={0} />')).toBe(0);
        expect(rawControls("<input type={'radio'} />")).toBe(0);
    });

    it('the word in a comment, a string or a .ts file is not a control', () => {
        expect(rawControls("// an <input> here\nconst s = '<input />';\n<p>{s}</p>")).toBe(0);
        expect(rawControls('const x = 1;', 'lib.ts')).toBe(0);
    });

    it('a local input recipe is a named class string, template or join; a kit import or the class of a label is not one', () => {
        expect(inputRecipes("const INPUT = 'w-full bg-well';")).toBe(1);
        expect(inputRecipes("const INPUT_MONO = cx(INPUT, 'font-mono');")).toBe(1);
        expect(inputRecipes('const SELECT = `bg-well ${FOCUS}`;')).toBe(1);
        expect(inputRecipes("function F() { const inputClass = 'rounded-lg'; return null; }")).toBe(1);
        expect(inputRecipes("const inputCls = cx('px-3', FOCUS);")).toBe(1);
        expect(inputRecipes("const RECORD_SELECT = cx(RECORD_INPUT, 'disabled:opacity-50');")).toBe(1);
        expect(inputRecipes("const FIELD = cx('w-full bg-well', FOCUS);")).toBe(1);
        expect(inputRecipes("const FIELD_LABEL = 'block font-mono uppercase';")).toBe(0);
        expect(inputRecipes("import { INPUT_CLASS } from './Field';\nconst FOCUS = 'outline-hidden';\nconst INPUTS = 3;")).toBe(0);
    });
});
