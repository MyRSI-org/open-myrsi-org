import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import type { User } from '../types';

// =============================================================================
// The org's audit log, its page: Admin Console › Server › Audit log on admin:audit:view, absent without it and for the system Client
// ROLE ID. Each line in the canvas's form (who, what, when): a member through MemberChip, the account owner as "The account owner" and
// never named, the platform as "Whoever runs this server", the purge as its own counted words. The filters and the cursor go to the
// server; a failed read never draws an empty log.
// =============================================================================

const h = vi.hoisted(() => ({ getStateSubset: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: vi.fn() } }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), openConsole: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: false }),
}));
// The frame's chrome (the area header, the footnote's own read) is the console shell's, tested there.
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    // The real ConsolePage draws its footnote from footnoteVerb (default 'change'): the stub keeps the verb it was handed.
    default: ({ children, footnoteVerb }: { children?: React.ReactNode; footnoteVerb?: string }) => <div data-console-page-stub="" data-footnote-verb={footnoteVerb ?? 'change'}>{children}</div>,
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: AuditLogPage } = await import('../components/views/admin/console/platform/AuditLogPage');
const { landAuditLine, auditLogQuery } = await import('../components/views/admin/console/platform/auditLogClient');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');
const { canOpenConsolePage } = await import('../lib/navManifest');
const { consolePagesFor, placeOf } = await import('../lib/adminConsole/pages');
const { isClientTier } = await import('../lib/clientTier');
const { permissionSatisfied } = await import('../lib/permissionImplications');

const user = (id: number, name: string) => ({ id, name, avatarUrl: null }) as unknown as User;
const ROSTER = new Map<number, User>([[11, user(11, 'Jim Halloran')], [12, user(12, 'Kell Varo')]]);

const AT = '2026-09-14T19:11:00.000Z';
const line = (over: Record<string, unknown>) => ({
    id: 'a1', at: AT, actor: { kind: 'member', memberId: 11 }, action: 'structure.unit.changed', area: 'structure', target: null, detail: null, ...over,
});
const answer = (lines: unknown[], next: string | null = null) => ({
    lines, meta: { cap: 50, returned: lines.length, saturated: next !== null, oldestIncludedAt: null }, next,
});

const lineOf = (id: string) => document.querySelector(`[data-audit-line="${id}"]`) as HTMLElement;
/** What a reader hears: the line's text without the avatars' decorative initials. */
const said = (el: HTMLElement): string => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ');
};
const reads = () => h.getStateSubset.mock.calls.map(([q]) => q as string);

function mount() {
    return render(
        <MemberChipRosterContext value={{ ...EMPTY_MEMBER_CHIP_ROSTER, byId: ROSTER, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }}>
            <AuditLogPage page="platform.audit" item={null} />
        </MemberChipRosterContext>,
    );
}

beforeEach(() => { h.getStateSubset.mockReset(); });
afterEach(cleanup);

describe('Audit log is a console page on admin:audit:view, absent otherwise', () => {
    const ctx = (held: string[], roleId: number) => ({
        hasPermission: (p: string) => permissionSatisfied(held, p),
        isClient: isClientTier({ roleId }, { clientRoleId: 9 }),
        features: {},
        governmentsEnabled: false,
    });

    it('opens for a holder of admin:audit:view, and is called Admin console › Server › Audit log', () => {
        expect(canOpenConsolePage('platform.audit', ctx(['admin:audit:view'], 3))).toBe(true);
        expect(consolePagesFor(['admin:audit:view'], () => true)).toEqual(['home', 'platform.audit']);
        expect(placeOf('platform.audit')).toBe('Admin console › Server › Audit log');
    });

    it('is absent for a member without it, whatever console permissions they hold', () => {
        const held = ['admin:access', 'admin:config:roles', 'admin:data:purge', 'admin:view:roster'];
        expect(canOpenConsolePage('platform.audit', ctx(held, 3))).toBe(false);
        expect(consolePagesFor(held, () => true)).not.toContain('platform.audit');
    });

    it('is absent for the system Client role by its id, even holding admin:audit:view', () => {
        expect(canOpenConsolePage('platform.audit', ctx(['admin:audit:view'], 9))).toBe(false);
    });
});

describe('Audit log lines', () => {
    it('is read only: its footnote says the viewer can see the page, never change it', async () => {
        h.getStateSubset.mockResolvedValue(answer([]));
        mount();
        await waitFor(() => expect(document.querySelector('[data-audit-empty]')).toBeTruthy());
        expect(document.querySelector('[data-console-page-stub]')?.getAttribute('data-footnote-verb')).toBe('see');
    });

    it('draws who, what and when: a member by their chip, the account owner unnamed, the platform as Whoever runs this server', async () => {
        h.getStateSubset.mockResolvedValue(answer([
            line({ id: 'a1', target: { kind: 'member', id: '12' }, action: 'people.member.banned', detail: 'until 2026-09-21' }),
            line({ id: 'a2', actor: { kind: 'account_owner' }, action: 'portal.ban.lifted', target: { kind: 'member', id: '12' } }),
            line({ id: 'a3', actor: { kind: 'platform' }, action: 'portal.structure.repaired' }),
            line({ id: 'a4', action: 'platform.data.purged', detail: 'purged 1,847 service requests older than 90 days' }),
            line({ id: 'a5', actor: { kind: 'member', memberId: 99 } }),
        ]));
        mount();
        await waitFor(() => expect(lineOf('a5')).toBeTruthy());

        expect(said(lineOf('a1'))).toContain('Jim Halloran banned a member Kell Varo · until 2026-09-21');
        expect(lineOf('a1').querySelectorAll('[data-member-chip]')).toHaveLength(2);
        expect(lineOf('a1').querySelector('time')?.getAttribute('dateTime')).toBe(AT);
        expect(lineOf('a1').textContent).toContain('People');

        expect(lineOf('a2').textContent).toContain('Whoever runs this server lifted a ban outside the console');
        expect(lineOf('a2').querySelector('[data-audit-signer="account_owner"]')).toBeTruthy();
        expect(lineOf('a2').textContent).toContain('Outside the console');

        expect(lineOf('a3').textContent).toContain('Whoever runs this server restored the permission sets outside the console');
        expect(lineOf('a3').textContent).not.toContain('The account owner');

        // The purge reads its counted words, never the generic phrase beside them.
        expect(said(lineOf('a4'))).toContain('Jim Halloran purged 1,847 service requests older than 90 days');
        expect(lineOf('a4').textContent).not.toContain('deleted old records');

        // A signer the roster does not carry is "A member", never their id.
        expect(lineOf('a5').textContent).toContain('A member changed a unit');
        expect(lineOf('a5').textContent).not.toContain('99');

        expect(reads()).toEqual(['audit_log']);
    });

    it('a failed read says it could not load, never "Nothing has been recorded yet."', async () => {
        h.getStateSubset.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
        mount();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument());
        expect(document.querySelector('[data-audit-empty]')).toBeNull();
        expect(screen.queryByText('Nothing has been recorded yet.')).toBeNull();
    });

    it('an empty log that was read says so', async () => {
        h.getStateSubset.mockResolvedValue(answer([]));
        mount();
        await waitFor(() => expect(screen.getByText('Nothing has been recorded yet.')).toBeInTheDocument());
    });
});

describe('Audit log filters and pages are the server\'s', () => {
    it('an area and a signer go to the read, and Clear all reads the whole log again', async () => {
        h.getStateSubset.mockResolvedValue(answer([line({ id: 'a1' })]));
        mount();
        await waitFor(() => expect(lineOf('a1')).toBeTruthy());

        fireEvent.click(screen.getAllByRole('button', { name: /^Area/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^People/ }));
        await waitFor(() => expect(reads()).toContain('audit_log&area=people'));

        fireEvent.click(screen.getAllByRole('button', { name: /^Signed by/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Whoever runs this server/ }));
        await waitFor(() => expect(reads()).toContain('audit_log&area=people&actor=owner'));

        fireEvent.click(screen.getAllByRole('button', { name: /^Signed by/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Kell Varo/ }));
        await waitFor(() => expect(reads()).toContain('audit_log&area=people&actor=12'));

        h.getStateSubset.mockResolvedValue(answer([]));
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' }).find((b) => b.offsetParent !== undefined)!);
        await waitFor(() => expect(screen.getByText('Nothing has been recorded yet.')).toBeInTheDocument());
        expect(reads()[reads().length - 1]).toBe('audit_log');
    });

    it('a filtered read with no lines says no lines match, not that nothing was recorded', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q === 'audit_log' ? answer([line({ id: 'a1' })]) : answer([])));
        mount();
        await waitFor(() => expect(lineOf('a1')).toBeTruthy());
        fireEvent.click(screen.getAllByRole('button', { name: /^Area/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Outside the console/ }));
        await waitFor(() => expect(screen.getByText('No lines match these filters.')).toBeInTheDocument());
        expect(reads()).toContain('audit_log&area=portal');
    });

    it('Older reads the page after the server\'s cursor', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q === 'audit_log'
            ? answer([line({ id: 'a1' })], 'CUR/1')
            : answer([line({ id: 'b1', action: 'modules.switches.changed' })])));
        mount();
        await waitFor(() => expect(lineOf('a1')).toBeTruthy());
        const pager = screen.getByRole('navigation', { name: /Audit log/ });
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        await waitFor(() => expect(lineOf('b1')).toBeTruthy());
        expect(reads()).toContain(`audit_log&after=${encodeURIComponent('CUR/1')}`);
    });
});

describe('the client lands only lines it can read', () => {
    it('drops a line with an unknown key or signer, and rebuilds the rest key by key', () => {
        expect(landAuditLine(line({ action: 'people.member.vanished' }))).toBeNull();
        expect(landAuditLine(line({ actor: { kind: 'owner' } }))).toBeNull();
        expect(landAuditLine(line({ actor: { kind: 'member', memberId: '11' } }))).toBeNull();
        const landed = landAuditLine({ ...line({ area: 'people', target: { kind: 'unit', id: '4', name: 'Leak' } }), email: 'x@y.z' });
        expect(landed).toEqual({ id: 'a1', at: AT, actor: { kind: 'member', memberId: 11 }, action: 'structure.unit.changed', area: 'structure', target: { kind: 'unit', id: '4' }, detail: null });
    });

    it('sends only a known area and a well-formed signer', () => {
        expect(auditLogQuery(null, { area: 'people', signer: 'owner' })).toBe('audit_log&area=people&actor=owner');
        expect(auditLogQuery('c', { area: 'nope' as never, signer: '1 OR 1=1' })).toBe('audit_log&after=c');
    });
});
