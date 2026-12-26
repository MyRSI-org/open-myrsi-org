import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// House rules, the org's own help as Wiki pages pinned to a screen.
//   - `help_house_rules` (lib/db/support/houseRules.ts): the pages pinned to that screen and shown in Help, through the Wiki's
//     read rule IN the query, so a page the reader may not read (a level above theirs, a caveat they do not hold) is not in the
//     answer at all; another org's, another screen's and an unticked page neither. The Wiki off answers none (the read map's
//     switch), a Client none (by the role id), and both are refused before any read.
//   - The save path's check (`houseRuleFieldsOf`): Show this in Help needs a screen the app knows; the answers are that
//     screen's, at most five; nothing written unless one of the three was sent.
//   - The panel's order (`placeHouseRules`): the platform's answer first, the org's rule under it; a rule naming no answer
//     shown sits after the answers.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, MARK, U } from './fixtures/wikiWorldSeed';
import { readHelpHouseRules } from '../lib/db/support/houseRules';
import { updateWikiPage } from '../lib/db/wiki';
import { houseRuleFieldsOf, houseRuleScreenLabel, HOUSE_RULE_WORDS, HOUSE_RULE_SCREENS } from '../lib/help/houseRuleScreens';
import { placeHouseRules, landHouseRules, type HouseRule } from '../lib/help/houseRules';
import { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } from '../api/query';

let org: string;
const pages = () => h.world.tables.wiki_pages;
const at = (id: string) => pages().find((p) => p.id === id)!;
const pin = (id: string, screen: string, answers: string[], updatedAt: string, extra: Record<string, unknown> = {}) =>
    Object.assign(at(id), { show_in_help: true, help_screen: screen, help_answers: answers, updated_at: updatedAt, ...extra });

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld({ ...seedWiki(org), settings: [] });
    for (const p of pages()) Object.assign(p, { show_in_help: false, help_screen: null, help_answers: [] });
});

describe('help_house_rules: the pages pinned to a screen, through the Wiki read rule in the query', () => {
    it('a page the reader may not read is not in the answer; unticked, another screen and another org neither', async () => {
        pin(P.open, 'dispatch', ['take-a-job-with-a-team', 'not-an-answer'], '2026-03-03T00:00:00.000Z', { summary: 'Two ships for Extreme Caution.' });
        pin(P.source, 'dispatch', [], '2026-03-02T00:00:00.000Z', { excerpt: 'Call it on Dispatch.' });
        pin(P.l3, 'dispatch', [], '2026-03-05T00:00:00.000Z');
        pin(P.alpha, 'dispatch', [], '2026-03-04T00:00:00.000Z');
        pin(P.child, 'operations', [], '2026-03-06T00:00:00.000Z');
        pin(P.bound, 'dispatch', [], '2026-03-07T00:00:00.000Z', { show_in_help: false });
        pin(P.foreign, 'dispatch', [], '2026-03-08T00:00:00.000Z');

        const low = await readHelpHouseRules(org, viewer(org), 'dispatch');
        expect(low.rules).toEqual([
            { id: P.open, title: 'Open page', blurb: 'Two ships for Extreme Caution.', answers: ['take-a-job-with-a-team'] },
            { id: P.source, title: 'Source page', blurb: 'Call it on Dispatch.', answers: [], classified: true },
        ]);
        expect(JSON.stringify(low)).not.toMatch(/Nightglass|Alpha compartment|Another org/);

        // Cleared for the level and holding the caveat: the two classified pages too, newest first, each marked.
        const high = await readHelpHouseRules(org, viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] }), 'dispatch');
        expect(high.rules.map((r) => [r.id, r.classified === true])).toEqual([[P.l3, true], [P.alpha, true], [P.open, false], [P.source, true]]);
    });

    it('fails closed: no org or a junk screen throws before any read; a failed read throws, never an empty answer', async () => {
        await expect(readHelpHouseRules('', viewer(org), 'dispatch')).rejects.toThrow(/organizationId is required/);
        await expect(readHelpHouseRules(org, viewer(org), 'Dispatch; drop')).rejects.toThrow(/screen key/);
        h.world.failOn = (table) => (table === 'wiki_pages' ? { code: 'XX000', message: 'down' } : null);
        await expect(readHelpHouseRules(org, viewer(org), 'dispatch')).rejects.toThrow();
    });

    it('is gated as the Wiki: wiki:view, the Wiki switch, and never the Client role', () => {
        expect(SUBSET_REQUIRED_PERMISSION.help_house_rules).toBe('wiki:view');
        expect(SUBSET_REQUIRED_FEATURE.help_house_rules).toBe('wiki');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('help_house_rules');
    });
});

describe('the save path\'s check of the three wiki fields', () => {
    it('nothing sent, nothing written; Show this in Help needs a known screen; answers are that screen\'s, at most five', () => {
        expect(houseRuleFieldsOf({})).toBeNull();
        expect(houseRuleFieldsOf({ showInHelp: true, helpScreen: 'dispatch', helpAnswers: ['take-a-job-with-a-team'] }))
            .toEqual({ show_in_help: true, help_screen: 'dispatch', help_answers: ['take-a-job-with-a-team'] });
        expect(houseRuleFieldsOf({ showInHelp: false, helpScreen: null, helpAnswers: [] })).toEqual({ show_in_help: false, help_screen: null, help_answers: [] });
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: null })).toThrow(HOUSE_RULE_WORDS.noScreen);
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'nowhere' })).toThrow(HOUSE_RULE_WORDS.badScreen);
        expect(() => houseRuleFieldsOf({ showInHelp: 'yes', helpScreen: 'dispatch' })).toThrow(HOUSE_RULE_WORDS.noScreen);
        // An answer of another screen, an unknown id, or a sixth: refused.
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'dispatch', helpAnswers: ['plan-an-operation'] })).toThrow(HOUSE_RULE_WORDS.badAnswers);
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'dispatch', helpAnswers: ['nope'] })).toThrow(HOUSE_RULE_WORDS.badAnswers);
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'me', helpAnswers: Array(6).fill('install-the-app') })).toThrow(HOUSE_RULE_WORDS.badAnswers);
        // Repeats collapse.
        expect(houseRuleFieldsOf({ showInHelp: true, helpScreen: 'me', helpAnswers: ['install-the-app', 'install-the-app'] })?.help_answers).toEqual(['install-the-app']);
        expect(HOUSE_RULE_SCREENS).toContain('dispatch');
        expect(HOUSE_RULE_SCREENS).not.toContain('help');
    });
    it('the picker names every screen in words, My account too, never by its raw key', () => {
        expect(houseRuleScreenLabel('account')).toBe('My account');
        const raw = HOUSE_RULE_SCREENS.filter((v) => houseRuleScreenLabel(v) === v);
        expect(raw).toEqual([]);
    });
    it('never a screen Help here is not drawn on: the Admin console is refused, so a rule is never pinned where nobody sees it', () => {
        expect(HOUSE_RULE_SCREENS).not.toContain('admin');
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'admin', helpAnswers: ['answer-member-reports'] })).toThrow(HOUSE_RULE_WORDS.badScreen);
        // Unticked while pinned to a screen no longer offered (the console, or one a later build drops): it leaves Help, the
        // stale screen and its answers cleared, never a refusal that keeps it there.
        expect(houseRuleFieldsOf({ showInHelp: false, helpScreen: 'admin', helpAnswers: ['answer-member-reports'] })).toEqual({ show_in_help: false, help_screen: null, help_answers: [] });
        expect(houseRuleFieldsOf({ showInHelp: false, helpScreen: 'gone-screen', helpAnswers: [] })).toEqual({ show_in_help: false, help_screen: null, help_answers: [] });
        expect(() => houseRuleFieldsOf({ showInHelp: true, helpScreen: 'help' })).toThrow(HOUSE_RULE_WORDS.badScreen);
        // The console's other screen keys still take a rule where Help here is drawn (Broadcasts sits in the shell).
        expect(houseRuleFieldsOf({ showInHelp: true, helpScreen: 'broadcasts', helpAnswers: [] })?.help_screen).toBe('broadcasts');
    });
});

describe('the save path writes the three fields with the page, this org\'s page only', () => {
    it('Save on Page settings pins the page; a refused field writes nothing, the page\'s own change included', async () => {
        const writer = viewer(org);
        await updateWikiPage(P.open, { overwrite: true, showInHelp: true, helpScreen: 'dispatch', helpAnswers: ['go-on-duty'] }, U.reader, org, writer);
        expect(at(P.open)).toMatchObject({ show_in_help: true, help_screen: 'dispatch', help_answers: ['go-on-duty'] });
        expect((await readHelpHouseRules(org, writer, 'dispatch')).rules.map((r) => r.id)).toEqual([P.open]);
        const title = at(P.open).title;
        await expect(updateWikiPage(P.open, { overwrite: true, title: 'Renamed', showInHelp: true, helpScreen: 'nowhere' }, U.reader, org, writer)).rejects.toThrow(HOUSE_RULE_WORDS.badScreen);
        expect(at(P.open)).toMatchObject({ title, help_screen: 'dispatch' });
        // Pinned to the Admin console (no Help here there): refused, nothing written.
        await expect(updateWikiPage(P.open, { overwrite: true, title: 'Renamed', showInHelp: true, helpScreen: 'admin', helpAnswers: ['answer-member-reports'] }, U.reader, org, writer)).rejects.toThrow(HOUSE_RULE_WORDS.badScreen);
        expect(at(P.open)).toMatchObject({ title, help_screen: 'dispatch', help_answers: ['go-on-duty'] });
        // Unticked: off the panel.
        await updateWikiPage(P.open, { overwrite: true, showInHelp: false, helpScreen: null, helpAnswers: [] }, U.reader, org, writer);
        expect((await readHelpHouseRules(org, writer, 'dispatch')).rules).toEqual([]);
        // A page the writer may not read is refused before anything is written, its fields untouched.
        await expect(updateWikiPage(P.l3, { overwrite: true, showInHelp: true, helpScreen: 'dispatch' }, U.reader, org, writer)).rejects.toThrow();
        expect(at(P.l3).show_in_help).toBe(false);
    });
});

describe('the panel\'s order', () => {
    const rule = (id: string, answers: string[]): HouseRule => ({ id, title: id, blurb: '', answers });
    it('the platform answer first, the rule under each shown answer it names; any other rule after the answers', () => {
        const placed = placeHouseRules([rule('a', ['go-on-duty']), rule('b', []), rule('c', ['plan-an-operation']), rule('d', ['go-on-duty', 'take-a-job-with-a-team'])], ['take-a-job-with-a-team', 'go-on-duty']);
        expect(placed.under.get('go-on-duty')?.map((r) => r.id)).toEqual(['a', 'd']);
        expect(placed.under.get('take-a-job-with-a-team')?.map((r) => r.id)).toEqual(['d']);
        expect(placed.after.map((r) => r.id)).toEqual(['b', 'c']);
    });
    it('an answer of another shape is a failed read, never an empty one', () => {
        expect(landHouseRules({ rules: [{ id: 'x', title: 't', blurb: '', answers: [] }] })).toEqual({ rules: [{ id: 'x', title: 't', blurb: '', answers: [] }] });
        expect(landHouseRules({ rules: [{ id: 1 }] })).toBeNull();
        expect(landHouseRules(null)).toBeNull();
    });
});
