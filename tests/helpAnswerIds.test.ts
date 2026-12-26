// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
    HELP_ANSWER_BANDS, HELP_ANSWER_BAND_COUNTS, HELP_ANSWER_ENTRIES, HELP_ANSWER_IDS, isHelpAnswerId,
} from '../lib/help/answerIds';
import { HELP_ANSWER_ID_MAX, WIKI_HELP_SCREEN_MAX } from '../lib/support/vocabulary';
import { CLIENT_EXTRA_VIEWS, NON_PLACE_LABELS, clientItemForView, itemForView } from '../lib/navManifest';
import { moduleSpec } from '../lib/modules';
import { isRetiredPermission } from '../lib/retiredPermissions';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

// =============================================================================
// The 41 answer ids (lib/help/answerIds.ts)
// =============================================================================
// So each id is unique and fits the text columns that store it, and everything an entry names is real: a permission in the catalogue, a
// view in the manifest, a module in the registry. A typo in any of them is red here, not a dead link in.

const memberOpens = (view: string): boolean =>
    itemForView(view) !== null || Object.prototype.hasOwnProperty.call(NON_PLACE_LABELS, view);
const clientOpens = (view: string): boolean => clientItemForView(view) !== null || CLIENT_EXTRA_VIEWS.includes(view);

describe('the ids', () => {
    it('are 41 and unique', () => {
        expect(HELP_ANSWER_IDS).toHaveLength(41);
        expect(new Set(HELP_ANSWER_IDS).size).toBe(41);
    });

    it('fit the columns that store them, and read as a word list a url can hold', () => {
        for (const id of HELP_ANSWER_IDS) {
            expect(id.length, id).toBeLessThanOrEqual(HELP_ANSWER_ID_MAX);
            expect(id, id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        }
    });

    it('are known to isHelpAnswerId, and nothing else is', () => {
        for (const id of HELP_ANSWER_IDS) expect(isHelpAnswerId(id), id).toBe(true);
        for (const other of ['', 'install-the-apps', 'constructor', '__proto__', 41, null, undefined]) expect(isHelpAnswerId(other), String(other)).toBe(false);
    });
});

describe('the bands', () => {
    it('are six, with the plan\'s counts 6, 9, 7, 6, 8, 5', () => {
        const counted = HELP_ANSWER_BANDS.map((band) => HELP_ANSWER_ENTRIES.filter((a) => a.band === band).length);
        expect(counted).toEqual([6, 9, 7, 6, 8, 5]);
        expect(HELP_ANSWER_BANDS.map((band) => HELP_ANSWER_BAND_COUNTS[band])).toEqual([6, 9, 7, 6, 8, 5]);
    });

    it('every entry sits in one of them', () => {
        for (const a of HELP_ANSWER_ENTRIES) expect(HELP_ANSWER_BANDS, a.id).toContain(a.band);
    });
});

describe('what an entry names is real', () => {
    const catalogue = permissionCatalogue();

    it('each permission is in the catalogue, and none is retired', () => {
        const named = HELP_ANSWER_ENTRIES.filter((a) => a.permission !== null);
        expect(named.length, 'vacuity: §6 names ten, H6 adds fifteen (ANSWERS-DRAFT Q2)').toBe(25);
        for (const a of named) {
            expect(catalogue.has(a.permission as string), `${a.id}: ${a.permission}`).toBe(true);
            expect(isRetiredPermission(a.permission as string), `${a.id}: ${a.permission}`).toBe(false);
        }
    });

    it('carries the permissions names and the fifteen of (each answer\'s first), each on its own job', () => {
        expect(Object.fromEntries(HELP_ANSWER_ENTRIES.filter((a) => a.permission !== null).map((a) => [a.id, a.permission]))).toEqual({
            'go-on-duty': 'user:toggle_duty',
            'take-a-job-with-a-team': 'request:dispatch',
            'close-a-job-and-debrief': 'request:complete',
            'send-an-emergency-message': 'admin:broadcast:eam',
            'warn-about-someone': 'intel:create',
            'log-a-sighting-or-record': 'intel:create',
            'apply-for-a-posting': 'hr:view',
            'training-and-sign-off': 'academy:view',
            'plan-an-operation': 'operations:create',
            'bring-my-ship': 'fleet:manage_own',
            'split-the-payout': 'operations:manage',
            'reopen-a-closed-operation': 'operations:manage',
            'fly-a-joint-operation': 'operations:create',
            'start-from-a-template': 'operations:create',
            'give-a-permission': 'admin:config:roles',
            'turn-a-module-on-or-off': 'admin:config:features',
            'connect-discord': 'admin:config:discord',
            'ban-and-lift-a-ban': 'admin:user:ban',
            'answer-member-reports': 'support:triage',
            'pin-a-house-rule': 'wiki:edit_page',
            'pay-someone-or-log-money': 'finance:manage',
            'check-the-treasury': 'finance:manage',
            'ask-the-quartermaster': 'qm:request',
            'list-on-the-marketplace': 'marketplace:list',
            'lend-or-book-a-ship': 'fleet:manage_own',
        });
    });

    it('each screen is a view the manifest knows and fits wiki_pages.help_screen', () => {
        for (const a of HELP_ANSWER_ENTRIES) {
            expect(a.screens.length, a.id).toBeGreaterThan(0);
            for (const view of a.screens) {
                expect(memberOpens(view) || clientOpens(view), `${a.id}: ${view}`).toBe(true);
                expect(view.length, `${a.id}: ${view}`).toBeLessThanOrEqual(WIKI_HELP_SCREEN_MAX);
            }
        }
    });

    it('each module is in the registry', () => {
        const modules = HELP_ANSWER_ENTRIES.filter((a) => a.module !== null);
        expect(modules.length, 'vacuity').toBeGreaterThan(10);
        for (const a of modules) expect(moduleSpec(a.module as string), `${a.id}: ${a.module}`).toBeDefined();
    });

    it('a screen is one its audience can open: a Client answer on a Client screen first, an everyone answer on a screen for each', () => {
        const client = HELP_ANSWER_ENTRIES.filter((a) => a.audience === 'client');
        expect(client.map((a) => a.id)).toEqual(['raise-a-request', 'why-no-another-request']);
        for (const a of client) expect(clientOpens(a.screens[0]), a.id).toBe(true);
        const everyone = HELP_ANSWER_ENTRIES.filter((a) => a.audience === 'everyone');
        expect(everyone.map((a) => a.band)).toEqual(Array(6).fill('getting-set-up'));
        for (const a of everyone) {
            expect(a.screens.some(memberOpens), a.id).toBe(true);
            expect(a.screens.some(clientOpens), a.id).toBe(true);
        }
        for (const a of HELP_ANSWER_ENTRIES.filter((x) => x.audience === 'member')) expect(a.screens.some(memberOpens), a.id).toBe(true);
    });
});

describe('the file itself', () => {
    it('holds no words: an entry is its id, band, screens, permission, module and audience', () => {
        for (const a of HELP_ANSWER_ENTRIES) {
            expect(Object.keys(a).sort(), a.id).toEqual(['audience', 'band', 'id', 'module', 'permission', 'screens']);
        }
    });

    it('imports nothing, so the server and the browser can both hold it', () => {
        const source = ts.createSourceFile('answerIds.ts', readFileSync('lib/help/answerIds.ts', 'utf8'), ts.ScriptTarget.Latest);
        expect(source.statements.filter((s) => ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s))).toEqual([]);
    });
});
