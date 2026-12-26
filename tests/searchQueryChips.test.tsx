import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import { announced, answer, callFor, fail, group, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// A pressed chip keeps every other chip and its count (27i: the chip, typed; same filter, same counts). "Did you mean" stands
// beside a module switched off, as the empty answer's "looked everywhere" does. `@` names no departed member (the server's
// roster leaves them out). A kind the server left out for an `@` it resolved says nothing of whether the viewer reads it, so
// a later failure of that kind is still said.
// =============================================================================

const h = vi.hoisted(() => ({
    calls: [] as RpcCall[],
    perms: new Set<string>(['user:view:roster']),
}));

vi.mock('../services/apiService', async () => {
    const { makeRpc: mk } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: mk(h.calls, { bandC: 'record' }) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => vi.fn() }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return { useAuth: () => ({ currentUser: { id: 99, timezone: 'UTC' }, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map([[7, { id: 7 }]]) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn(), viewMemberProfile: vi.fn() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

const roster = {
    ...EMPTY_MEMBER_CHIP_ROSTER,
    byId: new Map([
        [7, { id: 7, name: 'Mireille Okonkwo', rsiHandle: 'okonkwo' }],
        [8, { id: 8, name: 'Pilot Ann', rsiHandle: 'ann_rsi' }],
        [9, { id: 9, name: 'Kestrel Gone', rsiHandle: 'kgone', departedAt: '2026-09-01T00:00:00.000Z' }],
    ]),
} as never;

const mount = (r: unknown = roster) => render(<MemberChipRosterContext value={r as never}><SearchProvider><SearchPage /></SearchProvider></MemberChipRosterContext>);
const chip = (name: RegExp) => screen.queryByRole('button', { name });

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 12)));
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.perms = new Set(['user:view:roster']);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a pressed chip keeps the others (27i)', () => {
    it('pressing Wiki keeps People and its count; People can be pressed next, and the Wiki chip counts its own answer', async () => {
        mount();
        await typeTerm('kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [hit('member', '8', 'Pilot Ann')])));
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [hit('wiki', uuid(2), 'Kestrel doctrine')])));
        await land(callFor(h.calls, 'ledger'), answer());
        h.calls.length = 0;

        await act(async () => { fireEvent.click(chip(/^Wiki/) as HTMLElement); });
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(h.calls.map((c) => c.payload)).toEqual([{ q: 'type:wiki kestrel', kinds: ['wiki'] }]);
        await land(h.calls[0], answer(group('wiki', 'server', [hit('wiki', uuid(2), 'Kestrel doctrine'), hit('wiki', uuid(3), 'Kestrel drills')])));
        expect(chip(/^Wiki/)?.getAttribute('aria-pressed')).toBe('true');
        expect(chip(/^Wiki/)?.textContent).toContain('2');
        expect(chip(/^People/)?.textContent).toContain('1');
        expect(chip(/^All/)?.textContent).toContain('2');

        // People from Wiki, with no stop at All: the chips stay, the field holds People's token.
        h.calls.length = 0;
        await act(async () => { fireEvent.click(chip(/^People/) as HTMLElement); });
        expect((screen.getByRole('searchbox', { name: 'Search the org' }) as HTMLInputElement).value).toBe('type:people kestrel');
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(chip(/^Wiki/)).not.toBeNull();
        expect(h.calls.map((c) => c.payload.kinds)).toEqual([['member']]);
    });
});

describe('Did you mean beside a module switched off', () => {
    it('a misspelt colleague with Marketplace off still offers the name', async () => {
        mount();
        await typeTerm('okonkow');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
        await land(callFor(h.calls, 'request'), answer(group('wiki', 'server', [])));
        await land(callFor(h.calls, 'ledger'), answer(group('listing', 'off', [])));
        expect(document.querySelector('[data-empty-kinds]')?.textContent).toContain('Nothing matches');
        expect(screen.getByTestId('search-did-you-mean').textContent).toBe('Did you mean okonkwo?');
    });

    it('only switched-off groups: nothing was looked at, nothing offered', async () => {
        mount();
        await typeTerm('okonkow');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'request'), answer());
        await land(callFor(h.calls, 'ledger'), answer(group('listing', 'off', [])));
        expect(screen.queryByTestId('search-did-you-mean')).toBeNull();
    });
});

describe('@ and the roster the server reads', () => {
    it('a departed member is no one: the handle reads as words and every band is asked', async () => {
        mount();
        await typeTerm('kestrel @kgone');
        expect(within(screen.getByTestId('search-tokens')).getByRole('listitem').textContent).toBe('As words · @kgone');
        expect(h.calls).toHaveLength(3);
    });

    it('a kind the server left out for an @ it resolved is not taken as unreadable: its later failure is still said', async () => {
        // The browser does not hold the member (no roster yet); the server resolves her and answers the requests alone.
        mount(EMPTY_MEMBER_CHIP_ROSTER);
        await typeTerm('kestrel @okonkwo');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [hit('request', uuid(4), 'Kestrel pickup')])));
        await land(callFor(h.calls, 'ledger'), answer());

        await typeTerm('kestrel');
        await fail(callFor(h.calls, 'member'));
        await land(callFor(h.calls, 'request'), answer(group('request', 'server', [])));
        await land(callFor(h.calls, 'ledger'), answer());
        expect(announced()).toContain('Part of the search did not answer.');
    });
});
