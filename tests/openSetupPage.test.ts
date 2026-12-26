// The setup page itself, run as a browser runs it: what it shows for each state, and that it opens the app by itself.
import { readFileSync } from 'node:fs';
// @ts-expect-error the package has no types here
import { JSDOM as Jsdom } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { setupPage } from '../lib/setup/page';

const all = { state: 'upgrade', kind: 'upgrade', door: true, working: false, discord: true, needsAgreement: false, stuck: null };
const me = { ...all, me: { by: 'discord', name: 'Ada' }, agreed: false, backup: false, checked: false, job: null, refusal: null, steps: [], noDiscordKeys: false };
interface Dom { window: Window & typeof globalThis }
const JSDOM = Jsdom as new (html: string, o: { url: string; runScripts: 'dangerously'; beforeParse: (win: Window) => void }) => Dom;
let dom: Dom | null = null;
afterEach(() => dom?.window.close());

async function open(answers: Record<string, unknown>, url = 'http://localhost/') {
    const asked: Array<{ path: string; body: unknown }> = [];
    dom = new JSDOM(setupPage('bm9uY2U=', 'the-hash'), { url, runScripts: 'dangerously', beforeParse: (win) => {
        Object.assign(win, { fetch: async (path: string, o?: { body?: string }) => {
            asked.push({ path, body: o?.body ? JSON.parse(o.body) : undefined });
            const v = answers[path];
            const good = !(v instanceof Error);
            return { ok: good, json: async () => (good ? v : { message: v.message }), text: async () => String(v) };
        } });
    } });
    await tick();
    const doc = dom.window.document;
    const words = () => (doc.getElementById('app')!.textContent ?? '');
    const press = async (name: string) => { const b = [...doc.querySelectorAll('button')].find((x) => x.textContent === name); if (!b) throw new Error(`no button "${name}" in: ${words()}`); b.click(); await tick(); };
    return { doc, words, press, asked, answers };
}
const tick = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => { setImmediate(r); }); };

describe('for a visitor', () => {
    it('says what is wrong with an unreadable database, and to whom', async () => { const { words } = await open({ '/setup/state': { ...all, state: 'unreadable', kind: null } }); expect(words()).toMatch(/cannot reach its database/); expect(words()).toMatch(/SUPABASE_URL/); });
    it('offers the one step in Supabase with its text to copy', async () => {
        const { doc, words, press, answers } = await open({ '/setup/state': { ...all, door: false }, '/setup/setup.sql': 'select 1;', '/setup/look': { ...all, door: false } });
        expect(words()).toMatch(/One step in Supabase/); expect(doc.querySelector('textarea')!.value).toBe('select 1;'); expect([...doc.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy', 'I have run it']);
        await press('I have run it'); expect(words()).toMatch(/does not have it yet/);
        answers['/setup/look'] = all; await press('I have run it'); expect(words()).toMatch(/ready to upgrade/);
    });
    it('a new install with keys that are too easy to guess: which ones and how to make better, and nothing to press', async () => {
        const { doc, words } = await open({ '/setup/state': { ...all, state: 'empty', kind: 'install', weakKeys: ['JWT_SECRET'] } });
        expect(words()).toMatch(/Change one setting first/); expect(words()).toMatch(/JWT_SECRET/); expect(words()).toMatch(/openssl rand -hex 32/); expect(words()).toMatch(/Restart/);
        expect(doc.querySelectorAll('button, input')).toHaveLength(0);
        expect((await open({ '/setup/state': { ...all, state: 'empty', kind: 'install', weakKeys: ['JWT_SECRET', 'SECRETS_ENCRYPTION_KEY'] } })).words()).toMatch(/Change two settings first/);
    });
    it('while it runs: one line, and no step or name', async () => { const { words } = await open({ '/setup/state': { ...all, working: true } }); expect(words()).toMatch(/The setup is running/); });
    it('a refused sign-in says to ask an admin, and the address is clean again', async () => {
        const { words, asked } = await open({ '/setup/state': all, '/setup/signed-in': new Error("Ask your org's admin.") }, 'http://localhost/?code=abc&state=xyz');
        expect(asked[0]).toEqual({ path: '/setup/signed-in', body: { code: 'abc', state: 'xyz' } }); expect(words()).toMatch(/Ask your org's admin/); expect(dom!.window.location.search).toBe('');
    });
});

describe('for the admin', () => {
    it('shows the whole licence with a box that is not ticked, and agrees only when it is', async () => {
        const { doc, press, asked, words } = await open({ '/setup/state': me, '/setup/licence': 'Every word of it.', '/setup/agree': { ...me, agreed: true } });
        expect(doc.querySelector('.terms')!.textContent).toBe('Every word of it.');
        const box = doc.querySelector<HTMLInputElement>('#agree')!; expect(box.checked).toBe(false);
        await press('Continue'); expect(asked.some((a) => a.path === '/setup/agree')).toBe(false); expect(words()).toMatch(/Tick the box/);
        doc.querySelector<HTMLInputElement>('#agree')!.checked = true; await press('Continue');
        expect(asked.at(-1)).toEqual({ path: '/setup/agree', body: { agree: true, text: 'the-hash' } }); expect(words()).toMatch(/Before you upgrade/); expect(words()).toMatch(/v16-undo\.sql/);
    });
    it('checks before it offers the upgrade, and shows a refusal as text', async () => {
        const at = { ...me, agreed: true, backup: true };
        const { words, press, doc } = await open({ '/setup/state': at, '/setup/check': { ...at, refusal: { act: 'check', words: 'The table "<b>x</b>" is in the way. Nothing was changed.' } } });
        expect([...doc.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Check my data']);
        await press('Check my data'); expect(words()).toContain('The table "<b>x</b>" is in the way.');
        (await open({ '/setup/state': { ...at, checked: true } })).words(); expect(dom!.window.document.querySelector('button')!.textContent).toBe('Upgrade to v16');
    });
    it('names each part and the one that is tried again', async () => {
        const { words } = await open({ '/setup/state': { ...me, state: 'finishing', working: true, stuck: 'This part did not finish: X.', steps: [{ words: 'W', state: 'done' }, { words: 'X', state: 'failed' }] } });
        expect(words()).toMatch(/This part did not finish: X\. It is tried again by itself/); expect(words()).toMatch(/WDone/); expect(words()).toMatch(/XTrying again/);
    });
    it('shows what the upgrade had to change before going in', async () => { const { words } = await open({ '/setup/state': { state: 'ready', notes: ['6 texts were shortened.'] } }); expect(words()).toMatch(/v16 is ready/); expect(words()).toMatch(/6 texts were shortened/); });
});

it('a new install starts with the code from the console, and keeps it for the first sign-in', async () => {
    const s = { ...all, state: 'empty', kind: 'install', discord: false };
    const { doc } = await open({ '/setup/state': s, '/setup/code': { ...me, ...s, me: { by: 'console', name: null } }, '/setup/licence': 'L' });
    doc.querySelector<HTMLInputElement>('input[name=code]')!.value = 'setup-0a1b2c3d4e5f6071';
    doc.querySelector('form')!.dispatchEvent(new dom!.window.Event('submit', { cancelable: true })); await tick();
    expect(dom!.window.sessionStorage.getItem('myrsi_setup_code')).toBe('SETUP-0A1B2C3D4E5F6071'); expect(doc.querySelector('h1')!.textContent).toBe('The licence');
});
it('draws every word of the licence, without the marks of its file', async () => {
    const file = readFileSync('LICENCE.md', 'utf8').replaceAll('\r\n', '\n');
    const { doc } = await open({ '/setup/state': me, '/setup/licence': file });
    const bare = (t: string) => t.replace(/^(#+|>|-{3,}) ?/gm, '').replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1').replace(/[*<>`]/g, '').replace(/\s+/g, '');
    const drawn = doc.querySelector('.terms')!.textContent!;
    expect(drawn.replace(/\s+/g, '')).toBe(bare(file)); expect(drawn).not.toMatch(/\*\*|^#|\]\(|`/m);
    expect([...doc.querySelectorAll('.terms h2')].map((h) => h.textContent)).toContain('Noncommercial Purposes');
    expect(doc.querySelector('.terms p')!.textContent).toMatch(/ with one additional attribution condition/);
});

it('keeps what to press in sight on a long step, and starts the next one at its top', async () => {
    const { doc, press } = await open({ '/setup/state': me, '/setup/licence': 'L', '/setup/agree': { ...me, agreed: true } });
    const win = dom!.window; const to: number[] = [];
    Object.assign(win, { scrollTo: (_x: number, y: number) => { to.push(y); } }); Object.defineProperty(win, 'pageYOffset', { value: 900 });
    expect(doc.querySelector('.foot #agree')).not.toBeNull(); expect(doc.querySelector('.foot button')!.textContent).toBe('Continue');
    await press('Continue'); expect(to.at(-1)).toBe(900);
    doc.querySelector<HTMLInputElement>('#agree')!.checked = true; await press('Continue');
    expect(doc.querySelector('h1')!.textContent).toBe('Before you upgrade'); expect(to.at(-1)).toBe(0);
});

describe('the rings', () => {
    const rail = (doc: Document) => [...doc.querySelectorAll('.name:not(.gone)')].map((n) => `${n.textContent}${n.classList.contains('done') ? ' done' : n.classList.contains('now') ? ' now' : ''}`);
    const step = (doc: Document) => doc.querySelector('.step')?.textContent ?? null;
    const fresh = { ...me, state: 'empty', kind: 'install', discord: false };
    it.each([
        ['an upgrade before the paste', { ...all, door: false }, ['Supabase now', 'Sign in', 'Licence', 'Backup', 'Check', 'Upgrade', 'Ready'], 'Step 1 of 7'],
        ['an upgrade at the backup', { ...me, agreed: true }, ['Supabase done', 'Sign in done', 'Licence done', 'Backup now', 'Check', 'Upgrade', 'Ready'], 'Step 4 of 7'],
        ['an upgrade that runs', { ...me, agreed: true, backup: true, checked: true, job: { act: 'run', part: 'running' } }, ['Supabase done', 'Sign in done', 'Licence done', 'Backup done', 'Check done', 'Upgrade now', 'Ready'], 'Step 6 of 7'],
        ['a new install before the paste', { ...all, state: 'empty', kind: 'install', door: false, discord: false }, ['Supabase now', 'Code', 'Licence', 'Check', 'Install', 'Ready'], 'Step 1 of 6'],
        ['a new install before the code', { ...all, state: 'empty', kind: 'install', discord: false }, ['Supabase done', 'Code now', 'Licence', 'Check', 'Install', 'Ready'], 'Step 2 of 6'],
        ['a new install that was checked', { ...fresh, agreed: true, checked: true }, ['Supabase done', 'Code done', 'Licence done', 'Check done', 'Install now', 'Ready'], 'Step 5 of 6'],
        ['a file pasted by hand', { ...all, state: 'finishing', working: true, needsAgreement: true }, ['Supabase done', 'Sign in now', 'Licence', 'Ready'], 'Step 2 of 4'],
        ['a database that cannot be read', { ...all, state: 'unreadable', kind: null }, [], null],
        ['the end', { state: 'ready', notes: ['x'] }, ['Supabase done', 'Sign in done', 'Licence done', 'Backup done', 'Check done', 'Upgrade done', 'Ready done'], null],
    ])('%s', async (_what, state, names, words) => {
        const { doc } = await open({ '/setup/state': state, '/setup/licence': 'L', '/setup/setup.sql': 'S' });
        expect(rail(doc)).toEqual(names); expect(step(doc)).toBe(words);
        expect(doc.querySelectorAll('.step-ring:not(.gone)')).toHaveLength(names.length || 7);
        expect(doc.querySelector('#side')!.classList.contains('busy')).toBe(Boolean((state as { job?: unknown }).job) || Boolean((state as { working?: boolean }).working));
    });
});

it('gives the keyboard back after a redraw, and puts it on the title of a new step', async () => {
    const { doc, press } = await open({ '/setup/state': me, '/setup/licence': 'L', '/setup/agree': { ...me, agreed: true } });
    const go = () => [...doc.querySelectorAll('button')].find((b) => b.textContent === 'Continue')!;
    go().focus(); await press('Continue');
    expect(doc.querySelector('.foot .bad')!.textContent).toMatch(/Tick the box/); expect(doc.activeElement).toBe(go());
    doc.querySelector<HTMLInputElement>('#agree')!.checked = true; await press('Continue');
    expect(doc.activeElement).toBe(doc.querySelector('h1')); expect(doc.activeElement!.textContent).toBe('Before you upgrade');
});
it('leaves what went wrong with a step behind on the next one', async () => {
    const before = { ...all, door: false };
    const { words, press, answers } = await open({ '/setup/state': before, '/setup/setup.sql': 'S', '/setup/look': before });
    await press('I have run it'); expect(words()).toMatch(/does not have it yet/);
    answers['/setup/state'] = all;
    const soon = Date.now() + 12_000; while (!/ready to upgrade/.test(words()) && Date.now() < soon) await new Promise((r) => { setTimeout(r, 200); });
    expect(words()).toMatch(/ready to upgrade/); expect(words()).not.toMatch(/does not have it yet/);
}, 15_000);
it('names no step it has not seen, and keeps to the short way once the licence is asked for afterwards', async () => {
    const after = { ...all, state: 'finishing', working: true };
    const { doc } = await open({ '/setup/state': after }); expect(doc.querySelector('.step')).toBeNull();
    dom!.window.close();
    const asked = await open({ '/setup/state': { ...me, state: 'finishing', working: true, needsAgreement: true }, '/setup/licence': 'L', '/setup/agree': after });
    expect(asked.doc.querySelector('.step')!.textContent).toBe('Step 3 of 4');
    asked.doc.querySelector<HTMLInputElement>('#agree')!.checked = true; await asked.press('Continue');
    expect(asked.doc.querySelector('.step')!.textContent).toBe('Step 4 of 4');
});

it('a new install keeps its own steps to the end', async () => {
    const at = { ...me, state: 'empty', kind: 'install', discord: false, agreed: true, checked: true };
    const { doc, press } = await open({ '/setup/state': at, '/setup/run': { state: 'ready', notes: ['x'] } });
    await press('Install');
    expect([...doc.querySelectorAll('.name:not(.gone)')].map((n) => n.textContent)).toEqual(['Supabase', 'Code', 'Licence', 'Check', 'Install', 'Ready']);
    expect(doc.querySelectorAll('.name.done')).toHaveLength(6);
});

it('has no em dash, no address, no table or version in it, and a nonce that cannot break out', () => {
    const page = setupPage('bm9uY2U=', 'h');
    expect(page).not.toMatch(/\u2014|https?:\/\/|schema_version|public\.|16\.\d|15\.\d|<link|<img|innerHTML/);
    expect(setupPage('"><script>', 'h')).toContain('<script nonce="">');
});
