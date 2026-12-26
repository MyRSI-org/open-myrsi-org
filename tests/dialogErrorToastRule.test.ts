// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import noErrorToastInDialog from '../eslint-rules/no-error-toast-in-dialog.js';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A kit Modal says its own failure. An error toast raised while the dialog is open sits under its backdrop, inert, its
// clocks held: a press that seems to do nothing. `myrsi/no-error-toast-in-dialog` refuses an `addToast(..., { variant:
// 'error' })` in a component whose root is the <Modal>, or in a handler the Modal (or something inside it) runs: written
// inline there, named there, or called by an inline handler. Proven on code shapes, at error in the real config over the
// client tree, and over every file that renders a <Modal> today with directives off: the only toast left is the one
// raised after its dialog closed, said on its line.
// =============================================================================

const RULE = 'myrsi/no-error-toast-in-dialog';
const ROOT = process.cwd();
const forced = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [{
        files: ['**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser as never, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' as const } },
        plugins: { myrsi: { rules: { 'no-error-toast-in-dialog': noErrorToastInDialog as never } } },
        rules: { [RULE]: 'error' as const },
    }],
});

const lines = async (code: string): Promise<number[]> => {
    const [result] = await forced.lintText(code, { filePath: path.join(ROOT, 'components', 'probe', 'Probe.tsx') });
    const fatal = result.messages.filter((m) => m.fatal);
    expect(fatal, fatal.map((m) => m.message).join('; ')).toEqual([]);
    return result.messages.filter((m) => m.ruleId === RULE).map((m) => m.line);
};

const HEAD = "import React from 'react';\nimport { Modal } from '../shared/ui';\ndeclare const addToast: (...a: unknown[]) => void;\ndeclare const send: () => Promise<void>;\n";

describe('what the rule refuses', () => {
    it('a dialog component\'s submit that toasts its failure (line 8)', async () => {
        expect(await lines(`${HEAD}export function D({ onClose }: { onClose: () => void }) {
    const submit = async () => {
        try {
            await send();
            onClose();
        } catch (err) {
            addToast('Not sent', null, '', { variant: 'error', description: String(err) });
        }
    };
    return <Modal open onClose={onClose} title="T" onSubmit={() => { void submit(); }}>x</Modal>;
}
`)).toEqual([11]);
    });

    it('a dialog returned conditionally, inside a fragment, or as an arrow\'s body', async () => {
        const body = "    const fail = () => addToast('No', null, '', { variant: 'error' });\n";
        expect(await lines(`${HEAD}export function A({ open }: { open: boolean }) {\n${body}    return open && <Modal open onClose={fail} title="T">x</Modal>;\n}\n`)).toEqual([6]);
        expect(await lines(`${HEAD}export function B() {\n${body}    return <><p>a</p><Modal open onClose={fail} title="T">x</Modal></>;\n}\n`)).toEqual([6]);
        expect(await lines(`${HEAD}export const C = () => <Modal open onClose={() => addToast('No', null, '', { variant: 'error' })} title="T">x</Modal>;\n`)).toEqual([5]);
    });

    it('a page\'s handler the dialog runs: inline on the Modal or its footer, named there, or called by an inline handler', async () => {
        expect(await lines(`${HEAD}export function Page() {
    const remove = async () => { try { await send(); } catch { addToast('No', null, '', { variant: 'error' }); } };
    const archive = React.useCallback(async () => { try { await send(); } catch { addToast('No', null, '', { variant: 'error' }); } }, []);
    const page = async () => { try { await send(); } catch { addToast('Page', null, '', { variant: 'error' }); } };
    return (
        <div>
            <button type="button" onClick={() => { void page(); }}>Page act</button>
            <Modal open onClose={() => undefined} title="T" onSubmit={archive} footer={<button type="button" onClick={() => { void remove(); }}>Go</button>}>
                <button type="button" onClick={() => addToast('Inline', null, '', { variant: 'error' })}>Inline</button>
            </Modal>
        </div>
    );
}
`)).toEqual([6, 7, 13]);
    });
});

describe('what it leaves alone', () => {
    it('a success toast in a dialog, a warning, a page\'s own error toast, and a toast in a component that renders no Modal', async () => {
        expect(await lines(`${HEAD}export function D({ onClose }: { onClose: () => void }) {
    const submit = async () => { await send(); addToast('Sent', null, '', { variant: 'success' }); addToast('Late', null, '', { variant: 'warning' }); onClose(); };
    return <Modal open onClose={onClose} title="T" onSubmit={() => { void submit(); }}>x</Modal>;
}
export function Page() {
    const page = async () => { try { await send(); } catch { addToast('Page', null, '', { variant: 'error' }); } };
    return <div><button type="button" onClick={() => { void page(); }}>Go</button><Modal open onClose={() => undefined} title="T">x</Modal></div>;
}
export function Plain() {
    return <button type="button" onClick={() => addToast('No', null, '', { variant: 'error' })}>Go</button>;
}
`)).toEqual([]);
    });
});

describe('the real config holds it at error over the client tree', () => {
    const real = new ESLint({ cwd: ROOT });
    it.each(['components/modals/DispatchModal.tsx', 'components/views/marketplace/listings/ListingPage.tsx', 'components/shared/ui/surface/Modal.tsx'])('%s', async (file) => {
        const config = await real.calculateConfigForFile(path.join(ROOT, file)) as { rules?: Record<string, unknown> };
        const entry = config.rules?.[RULE];
        const severity = Array.isArray(entry) ? entry[0] : entry;
        expect(severity === 2 || severity === 'error', `${file}: ${JSON.stringify(entry)}`).toBe(true);
    });
});

/** Every client file that renders a <Modal>, read off the tree. */
function modalFiles(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, entry.name);
        if (entry.isDirectory()) modalFiles(at, out);
        else if (entry.name.endsWith('.tsx') && /<Modal\b/.test(fs.readFileSync(at, 'utf8'))) out.push(at);
    }
    return out;
}

describe('the tree today, directives off', () => {
    it('the only error toast a dialog runs is the one raised after its dialog closed, said on its line', async () => {
        const files = modalFiles(path.join(ROOT, 'components'));
        expect(files.length).toBeGreaterThan(100);
        const results = await forced.lintFiles(files);
        const found = results.flatMap((r) => r.messages.filter((m) => m.ruleId === RULE)
            .map(() => path.relative(ROOT, r.filePath).split(path.sep).join('/')));
        expect(found).toEqual(['components/modals/AddResponderModal.tsx']);
        const own = fs.readFileSync(path.join(ROOT, 'components/modals/AddResponderModal.tsx'), 'utf8');
        expect(own).toMatch(/eslint-disable-next-line myrsi\/no-error-toast-in-dialog -- the dialog closed before the answer came/);
    }, timeBudget(120_000));
});
