// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { HELP_ANSWER_ENTRIES, HELP_ANSWER_IDS } from '../lib/help/answerIds';
import { HELP_ANSWERS, HELP_ANSWER_WORDS, helpAnswerById, type HelpAnswerLink } from '../lib/help/answers';
import { CLIENT_EXTRA_VIEWS, NON_PLACE_LABELS, clientItemForView, consoleAddressPage, itemForView, type ViewGateContext } from '../lib/navManifest';
import { linkTargetView, parseAddress } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';
import { RADIO_LINK } from '../lib/commsVoice';
import { APP_VERSION, RELEASE_KEY } from '../lib/version';
import { isRetiredPermission } from '../lib/retiredPermissions';
import { permissionCatalogue } from './fixtures/permissionCatalogue';
import { misplacedSidebarPaths } from './helpers/sidebarPaths';

// =============================================================================
// The registry (lib/help/answers.ts over lib/help/answerIds.ts)
// =============================================================================
// Exactly those 41, none added, none missing, each carrying the band, screens, permission, module and audience answerIds.ts gives
// it. Every link goes somewhere the app can open (a view the manifest knows, a console page the console knows, the radio), every
// permission is in the catalogue, and every answer says which build it was checked against.

const memberOpens = (view: string): boolean =>
    itemForView(view) !== null || Object.prototype.hasOwnProperty.call(NON_PLACE_LABELS, view);
const clientOpens = (view: string): boolean => clientItemForView(view) !== null || CLIENT_EXTRA_VIEWS.includes(view);

// Everyone and everything on: a console page that resolves here is one the console knows.
const allOn: ViewGateContext = {
    hasPermission: () => true,
    isClient: false,
    features: new Proxy({}, { get: () => ({ enabled: true }) }) as ViewGateContext['features'],
    governmentsEnabled: true,
};

/** The view a link lands on, or 'radio' for the dock; null where the app's opener would refuse it as a shape. */
function landing(link: HelpAnswerLink): { kind: 'view' | 'console' | 'radio'; key: string } | null {
    if (link.to === RADIO_LINK) return { kind: 'radio', key: RADIO_LINK };
    if (link.to.startsWith('?')) {
        const address = parseAddress(link.to);
        if (address.view === 'admin' && address.page !== undefined) {
            const page = consoleAddressPage(address.page, address.pageFallbacks, allOn);
            return page === null ? null : { kind: 'console', key: page };
        }
    }
    if (!isNotificationLink(link.to)) return null;
    const view = linkTargetView(link.to, 1);
    return view === null ? null : { kind: 'view', key: view };
}

describe('the registry', () => {
    it('holds exactly the 41 ids of answerIds.ts, each once, in its order', () => {
        const ids = HELP_ANSWER_WORDS.map((w) => w.id);
        expect(new Set(ids).size, 'unique').toBe(ids.length);
        expect(ids).toEqual([...HELP_ANSWER_IDS]);
        expect(HELP_ANSWERS.map((a) => a.id)).toEqual([...HELP_ANSWER_IDS]);
        expect(HELP_ANSWERS).toHaveLength(41);
    });

    it('carries the band, screens, permission, module and audience answerIds.ts gives each id', () => {
        for (const entry of HELP_ANSWER_ENTRIES) {
            const a = helpAnswerById(entry.id);
            expect(a, entry.id).not.toBeNull();
            expect({ band: a!.band, screens: a!.screens, permission: a!.permission, module: a!.module, audience: a!.audience }, entry.id)
                .toEqual({ band: entry.band, screens: entry.screens, permission: entry.permission, module: entry.module, audience: entry.audience });
        }
    });

    it('every answer has its job, its one paragraph and its button', () => {
        for (const a of HELP_ANSWERS) {
            expect(a.title.trim().length, a.id).toBeGreaterThan(5);
            expect(a.body.trim().length, a.id).toBeGreaterThan(80);
            expect(a.link.label.trim().length, a.id).toBeGreaterThan(3);
            for (const step of a.steps) expect(step.trim().length, a.id).toBeGreaterThan(3);
        }
    });

    it('a sidebar direction names the group the manifest puts that row in', () => {
        const words = HELP_ANSWERS.flatMap((a) => [a.body, ...a.steps]).join('\n');
        // vacuity: the registry does give a sidebar direction.
        expect(words).toContain('Org › Broadcasts');
        expect(misplacedSidebarPaths(words)).toEqual([]);
    });
});

describe('the links', () => {
    it('each goes to a view the manifest knows, a console page the console knows, or the radio', () => {
        for (const a of HELP_ANSWERS) {
            const to = landing(a.link);
            expect(to, `${a.id}: ${a.link.to}`).not.toBeNull();
            if (to!.kind === 'view') expect(memberOpens(to!.key) || clientOpens(to!.key), `${a.id}: ${to!.key}`).toBe(true);
        }
    });

    it("a Client's answers, and the everyone answers, have a link a Client can open", () => {
        for (const a of HELP_ANSWERS.filter((x) => x.audience !== 'member')) {
            const link = a.clientLink ?? a.link;
            const to = landing(link);
            expect(to, a.id).not.toBeNull();
            if (to!.kind === 'view') expect(clientOpens(to!.key), `${a.id}: ${to!.key}`).toBe(true);
            else expect(to!.kind, `${a.id}: a Client has no console`).not.toBe('console');
        }
    });

    it("an operation's tab is named only on an answer whose screens hold the operation's page", () => {
        const tabbed = HELP_ANSWERS.filter((a) => a.operationTab !== undefined);
        expect(tabbed.map((a) => a.id)).toEqual(['bring-my-ship', 'split-the-payout']);
        for (const a of tabbed) expect(a.screens, a.id).toContain('operation-detail');
    });
});

describe('the permissions', () => {
    const catalogue = permissionCatalogue();

    it('each named permission is in the catalogue and none is retired', () => {
        const named = HELP_ANSWERS.filter((a) => a.permission !== null);
        expect(named.length, 'vacuity: ten from §6, fifteen from Q2').toBe(25);
        for (const a of named) {
            expect(catalogue.has(a.permission as string), `${a.id}: ${a.permission}`).toBe(true);
            expect(isRetiredPermission(a.permission as string), `${a.id}: ${a.permission}`).toBe(false);
        }
    });

    it('every job behind a permission says who can do it; a Client or everyone answer never names one', () => {
        for (const a of HELP_ANSWERS) {
            if (a.permission !== null) expect(a.ifYouCant, a.id).not.toBeNull();
            if (a.audience !== 'member') expect(a.ifYouCant, a.id).toBeNull();
        }
    });
});

describe('the stamp', () => {
    it('each answer names the release line and the day it was checked, never a line newer than this build', () => {
        const [major, minor] = RELEASE_KEY.split('.').map(Number);
        const patch = Number(APP_VERSION.split(/[.-]/)[2]);
        const today = new Date().toISOString().slice(0, 10);
        for (const a of HELP_ANSWERS) {
            // The release line (16.0), or the build the words were re-checked on (16.0.5, a release line of lib/changelog).
            expect(a.checked.line, a.id).toMatch(/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/);
            const [m, n, p] = a.checked.line.split('.').map(Number);
            expect(m < major || (m === major && n <= minor), `${a.id}: ${a.checked.line} after ${RELEASE_KEY}`).toBe(true);
            if (p !== undefined && m === major && n === minor) expect(p <= patch, `${a.id}: ${a.checked.line} after ${APP_VERSION}`).toBe(true);
            expect(a.checked.on, a.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(Number.isNaN(new Date(`${a.checked.on}T00:00:00Z`).getTime()), a.id).toBe(false);
            expect(a.checked.on <= today, `${a.id}: checked in the future`).toBe(true);
        }
    });
});

describe('the words on screen', () => {
    const shown = (a: (typeof HELP_ANSWERS)[number]): string[] =>
        [a.title, a.body, ...a.steps, a.link.label, a.clientLink?.label ?? '', a.ifYouCant ?? ''];

    it('carry no em dash and no permission code (the draft names them for the owner; the screen uses their words)', () => {
        for (const a of HELP_ANSWERS) {
            for (const text of shown(a)) {
                expect(text, a.id).not.toMatch(/—/);
                expect(text, a.id).not.toMatch(/`|\b[a-z]+:[a-z_]+(?::[a-z_]+)?\b/);
            }
        }
    });
});
