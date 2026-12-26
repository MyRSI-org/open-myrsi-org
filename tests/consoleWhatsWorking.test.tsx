import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { capabilityStatusOf, type CapabilityFacts, type CapabilityRow, type CapabilityStatus } from '../lib/capabilityStatus';
import { KIND_SPEC, type PlatformNoticeKind } from '../lib/platformNotices';
import { canOpenPage, consolePage, consolePagesFor, consoleAreasFor, type ModuleOn } from '../lib/adminConsole/pages';
import { canOpenConsolePage } from '../lib/navManifest';
import { LINE_REMEDIES, PART_REMEDIES, STAR_COMMS_REMEDY, incidentOfRow, openIncidents, remedyFor } from '../components/views/admin/console/connections/whatsWorkingModel';
import type { PlatformNotice as Notice } from '../types';

// =============================================================================
// What's working in the Admin console. Connections › What's working, on the console's own gate (admin:access), never on the
// Connections Overview and never a Client's; the member's five rows with what to do under each row that is not normal (fixed
// words per part, whatsWorkingModel.ts), the open incidents above, each row an open incident took linking to its band, the
// resolved incidents under it.
// =============================================================================

const h = vi.hoisted(() => ({
    notices: [] as unknown[],
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../components/open/ServerHealth', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt, useAuth: () => ({ currentUser: { id: 7, roleId: 2 } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ platformNotices: h.notices, platformIncidents: [], refreshPlatformNotices: async () => undefined }),
}));
// The console frame is the shell's (tests/adminConsole*.test.tsx); here only what the page puts in it.
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children, explainer }: { children?: React.ReactNode; explainer?: React.ReactNode }) => (
        <section aria-label="console page"><p data-explainer="">{explainer}</p>{children}</section>
    ),
}));

const { default: WhatsWorkingPage } = await import('../components/views/admin/console/connections/WhatsWorkingPage');

const CHECKED = '2026-11-21T09:00:00.000Z';
const NOW = Date.parse(CHECKED) + 40_000;
const VOICE_DOWN = 'Voice is down';
const facts = (over: Partial<CapabilityFacts> = {}): CapabilityFacts => ({
    checkedAt: CHECKED,
    livekit: { state: 'live', complete: true },
    discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 },
    starComms: { state: 'read', nets: 0 },
    eam: { pushConfigured: true, route: 'gone', audience: 'read', unreachable: 0 },
    database: { down: false, since: null },
    notices: [{ kind: 'incident', component: 'voice', title: VOICE_DOWN, stillWorks: 'Discord nets still work.', startsAt: '2026-11-21T08:40:00Z' }],
    ...over,
});
const answer = (over: Partial<CapabilityFacts> = {}): CapabilityStatus => capabilityStatusOf(facts(over), { sender: true, admin: true });
const notice = (kind: PlatformNoticeKind, over: Partial<Notice> = {}): Notice => ({
    id: `n-${kind}`, kind, title: VOICE_DOWN, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-11-21T08:00:00Z', expiresAt: null, component: 'voice', stillWorks: 'Discord nets still work.',
    startsAt: '2026-11-21T08:40:00Z', endsAt: null, policyPath: null, updatedAt: '2026-11-21T08:00:00Z', ...over,
});
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const rowEl = (key: string) => document.querySelector<HTMLElement>(`[data-capability="${key}"]`)!;
const page = (read: () => Promise<CapabilityStatus> = async () => answer()) =>
    render(<WhatsWorkingPage page="connections.status" item={null} read={read} now={NOW} />);

beforeEach(() => { h.notices = []; });
afterEach(() => { cleanup(); });

describe("the page's place and gate: the console's own, never the Overview's, never a Client's", () => {
    const allOn: ModuleOn = () => true;

    it('is Connections › What\'s working, opened by admin:access alone', () => {
        expect(consolePage('connections.status')).toMatchObject({ area: 'connections', label: "What's working", anyOf: ['admin:access'] });
        expect(canOpenPage(['admin:access'], 'connections.status', allOn)).toBe(true);
        expect(canOpenPage(['admin:config:discord', 'comms:manage', 'admin:config:tools'], 'connections.status', allOn)).toBe(false);
        expect(consoleAreasFor(['admin:access'], allOn)).toContain('connections');
    });

    it('never opens the Connections Overview (the org\'s own services\' health) for its holders', () => {
        expect(canOpenPage(['admin:access'], 'connections', allOn)).toBe(false);
        expect(consolePagesFor(['admin:access'], allOn)).not.toContain('connections');
        expect(consolePagesFor(['admin:access'], allOn)).toContain('connections.status');
    });

    it('a Client never opens it, whatever the role holds', () => {
        const ctx = { hasPermission: (p: string) => p === 'admin:access', isClient: true, features: undefined, governmentsEnabled: false };
        expect(canOpenConsolePage('connections.status', ctx)).toBe(false);
        expect(canOpenConsolePage('connections.status', { ...ctx, isClient: false })).toBe(true);
    });
});

describe('what to do about each part (whatsWorkingModel)', () => {
    const row = (over: Partial<CapabilityRow>): CapabilityRow => ({ key: 'voice', state: 'normal', lines: [], ...over });

    it('a normal row has nothing to do', () => {
        for (const key of ['voice', 'presence', 'moves', 'eam', 'rest'] as const) expect(remedyFor(row({ key, lines: [{ kind: 'rest_ok' }] }))).toBeNull();
    });

    it('by state: trouble, could not check, not set up (the voice rows alone have set-up words)', () => {
        expect(remedyFor(row({ key: 'voice', state: 'down' }))).toBe(PART_REMEDIES.voice.trouble);
        expect(remedyFor(row({ key: 'presence', state: 'frozen' }))).toBe(PART_REMEDIES.presence.trouble);
        expect(remedyFor(row({ key: 'moves', state: 'ask' }))).toBe(PART_REMEDIES.moves.trouble);
        expect(remedyFor(row({ key: 'rest', state: 'unchecked' }))).toBe(PART_REMEDIES.rest.unchecked);
        expect(remedyFor(row({ key: 'voice', state: 'not_set_up', lines: [{ kind: 'voice_none' }] }))).toBe(PART_REMEDIES.voice.notSetUp);
        expect(PART_REMEDIES.eam.notSetUp).toBeNull();
        expect(PART_REMEDIES.rest.notSetUp).toBeNull();
    });

    it("voice on Star Comms alone is never told to set up a voice server: MyRSI doesn't check it", () => {
        expect(remedyFor(row({ key: 'voice', state: 'not_set_up', lines: [{ kind: 'starcomms_only' }] }))).toBe(STAR_COMMS_REMEDY);
    });

    it('a line the org can fix gets its fix, unless an open notice took the row (then the trouble is ours)', () => {
        expect(remedyFor(row({ key: 'eam', state: 'partly', lines: [{ kind: 'eam_ok' }, { kind: 'eam_discord_gone' }] }))).toBe(LINE_REMEDIES.eam_discord_gone);
        expect(remedyFor(row({ key: 'eam', state: 'partly', lines: [{ kind: 'eam_ok' }, { kind: 'eam_discord_no_bot' }] }))).toBe(LINE_REMEDIES.eam_discord_no_bot);
        const taken = row({ key: 'eam', state: 'partly', lines: [{ kind: 'notice', title: 'Push is down', stillWorks: 'In-app works.' }, { kind: 'eam_in_app' }, { kind: 'eam_discord_gone' }] });
        expect(remedyFor(taken)).toBe(PART_REMEDIES.eam.trouble);
    });

    it('the words are plain: no em dash, British spelling of what the page says', () => {
        const all = [...Object.values(PART_REMEDIES).flatMap((r) => [r.trouble, r.unchecked, r.notSetUp ?? '']), STAR_COMMS_REMEDY, ...Object.values(LINE_REMEDIES)];
        for (const w of all) expect(w).not.toMatch(/—/);
    });

    it('open incidents are the live incident and degraded notices, an expired one retired', () => {
        const live = notice('incident');
        const degraded = notice('degraded', { id: 'd' });
        const expired = notice('incident', { id: 'x', expiresAt: new Date(NOW - 1000).toISOString() });
        const resolved = notice('resolved', { id: 'r' });
        expect(openIncidents([live, degraded, expired, resolved, notice('release', { id: 'rel' }), null, 'x'], NOW).map((n) => n.id)).toEqual(['n-incident', 'd']);
        expect(openIncidents(null, NOW)).toEqual([]);
    });

    it("a row's incident is the open notice whose title its words carry", () => {
        const r = row({ key: 'voice', state: 'down', lines: [{ kind: 'notice', title: ` ${VOICE_DOWN} `, stillWorks: 'x' }] });
        expect(incidentOfRow(r, [notice('incident')])?.id).toBe('n-incident');
        expect(incidentOfRow(r, [notice('incident', { title: 'Something else' })])).toBeNull();
        expect(incidentOfRow(row({ key: 'rest', state: 'normal', lines: [{ kind: 'rest_ok' }] }), [notice('incident')])).toBeNull();
    });
});

describe("the console's page", () => {
    it('draws the five rows with what to do under each one that is not normal, and nothing under a normal one', async () => {
        page();
        await flush();
        expect(document.querySelectorAll('[data-capability]')).toHaveLength(5);
        expect(within(rowEl('voice')).getByText(PART_REMEDIES.voice.trouble)).toBeTruthy();
        expect(rowEl('voice').querySelector('[data-remedy]')!.textContent).toContain('What to do:');
        expect(within(rowEl('eam')).getByText(LINE_REMEDIES.eam_discord_gone!)).toBeTruthy();
        expect(rowEl('rest').querySelector('[data-state]')!.textContent).toBe('NORMAL');
        expect(rowEl('rest').querySelector('[data-remedy]')).toBeNull();
        // The parts behind each row, as the server gives admin:access.
        expect(rowEl('voice').querySelector('[data-parts]')!.textContent).toBe('LiveKit');
        expect(document.body.textContent).toContain('What it means, and what to do');
        expect(document.body.textContent).not.toMatch(/—/);
    });

    it('the open incident stands above the rows, and each row it took links to it, the link moving the focus to its band', async () => {
        h.notices = [notice('incident'), notice('policy', { id: 'p', title: 'New terms', component: 'platform' })];
        page();
        await flush();
        const open = screen.getByTestId('open-incidents');
        expect(within(open).getByRole('heading', { name: 'Open incidents' })).toBeTruthy();
        const bands = open.querySelectorAll('[data-platform-notice]');
        expect(Array.from(bands, (b) => b.getAttribute('data-platform-notice'))).toEqual(['incident']);
        // Above the board in the page's order.
        expect(open.compareDocumentPosition(rowEl('voice')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(rowEl('rest').querySelector('[data-incident-link]')).toBeNull();
        const link = within(rowEl('voice')).getByRole('button', { name: 'See the incident' });
        fireEvent.click(link);
        expect(document.activeElement).toBe(open.querySelector('[data-incident-id="n-incident"]'));
        expect(rowEl('presence').querySelector('[data-incident-link]')).not.toBeNull();
    });

    it('no open incident draws no list and no link; a resolved notice is never an open one', async () => {
        h.notices = [notice('resolved')];
        page(async () => answer({ notices: [] }));
        await flush();
        expect(screen.queryByTestId('open-incidents')).toBeNull();
        expect(document.querySelector('[data-incident-link]')).toBeNull();
        expect(rowEl('voice').querySelector('[data-remedy]')).toBeNull();
    });

    it('a failed read says so and draws no row and no advice (never a guess)', async () => {
        page(async () => { throw new Error('503'); });
        await flush();
        expect(screen.getByRole('alert').textContent).toContain("Couldn't check what's working.");
        expect(document.querySelector('[data-remedy]')).toBeNull();
    });

    it('the resolved incidents sit under the rows', async () => {
        page();
        await flush();
        const resolved = screen.getByTestId('status-incidents');
        expect(rowEl('rest').compareDocumentPosition(resolved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});
