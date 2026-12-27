// The screens of an alliance with an org on myrsi.org: what each viewer may press, what is asked before it, and what is said.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllyDesk, AllyOf } from '../lib/myrsiAlly/types';

const h = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn(), toast: vi.fn(), may: new Set<string>(), talk: null as unknown, asked: [] as Array<string | null>, open: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.may.has(p), currentUser: { id: 1, name: 'Jo' } }), useFormatDate: () => String }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Open' }, { level: 2, name: 'Confidential' }] }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAlliances: h.open }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../components/views/alliances/shared/useLinkRead', () => ({
    useLinkRead: (subset: string | null) => { h.asked.push(subset); return subset?.startsWith('link_partner_talk') ? { status: 'ready', data: h.talk, reload: vi.fn() } : { status: 'loading', data: null, reload: vi.fn() }; },
}));
const { default: PartnerPage } = await import('../components/views/alliances/partners/PartnerPage');
const { default: PartnersPage } = await import('../components/views/alliances/partners/PartnersPage');
const { default: PairDialog } = await import('../components/views/alliances/partners/PairDialog');

const A = 'a0000000-0000-4000-8000-0000000000a1', ORG = 'c0000000-0000-4000-8000-0000000000c1';
const desk = (more: Partial<AllyDesk> = {}): AllyDesk => ({ state: 'on', takesRequests: true, paused: null, failures: 0, lastOkAt: null, live: 1, held: 0, ...more });
const theirs = { reports: true, advisories: false, bulletins: false, places: false, operations: true, upTo: 1, levels: [{ n: 0, name: 'Public' }, { n: 1, name: 'Members' }, { n: 2, name: 'Restricted' }] };
const partner = (ally: Partial<AllyOf> = {}, more: object = {}) => ({
    id: A, name: 'Lyra', theirName: null, tag: 'LYRA', blurb: 'We haul.', status: 'Active', type: 'Alliance', lastContactAt: null, label: 'Lyra', baseUrl: '', inboundMaxClearance: 0, outboundMaxClearance: 2, channels: { operations: true, bulletins: false }, pairingState: 'active',
    codeEntered: false, hasKey: false, createdAt: '2949-01-01T00:00:00.000Z', health: 'unknown', failures: 0, lastOkAt: null, nextAttemptAt: null, alert: null, nameClash: null,
    ally: { asked: null, message: null, held: null, waiting: false, ended: null, places: false, theirs, links: { rsi: 'LYRA', web: 'https://lyra.example.org', focus: ['Cargo'] }, unread: 0, cut: false, ...ally }, ...more,
});
const read = (p: unknown, d = desk()) => ({ status: 'ready', data: { managed: true, partners: [p], card: {}, ceiling: 5, desk: d }, reload: vi.fn() }) as never;
const page = (p: unknown, d = desk()) => { render(<PartnerPage id={A} read={read(p, d)} onPairAgain={vi.fn()} onAskAgain={vi.fn()} />); };
const acts = () => h.rpc.mock.calls;
beforeEach(() => { h.rpc.mockReset().mockResolvedValue({}); h.confirm.mockReset().mockResolvedValue(true); h.toast.mockReset(); h.asked = []; h.may = new Set(['alliance:view', 'alliance:manage', 'alliance:sign']); h.talk = { messages: [], notes: [] }; });
afterEach(cleanup);

describe('a request of theirs', () => {
    const asked = partner({ asked: 'them', message: 'Hello <b>there</b>', theirs: null }, { status: 'Pending', channels: {} });
    it('is accepted or declined, and says what a yes switches on', async () => {
        page(asked);
        expect(screen.getByText('Hello <b>there</b>')).toBeInTheDocument();
        expect(screen.getByText(/Accepting turns on joint operations/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
        await waitFor(() => expect(acts()).toEqual([['alliance:answer_org', { partnerId: A, yes: true }]]));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Decline' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
        expect(acts()).toHaveLength(1);
        fireEvent.click(within(screen.getByTestId('ally-request')).getByRole('button', { name: 'Decline' }));
        await waitFor(() => expect(acts()[1]).toEqual(['alliance:answer_org', { partnerId: A, yes: false }]));
    });
    it('is read, not answered, by somebody who does not sign; and has no messages yet', () => {
        h.may.delete('alliance:sign');
        page(asked);
        expect(screen.queryByRole('button', { name: /Accept|Decline/ })).toBeNull();
        expect(h.asked.some((s) => s?.startsWith('link_partner_talk'))).toBe(false);
    });
});

describe('an alliance', () => {
    it('shows both halves, with the names both sides have for a level', () => {
        page(partner());
        expect(screen.getByLabelText('Classification limit')).toHaveDisplayValue('2 · Confidential');
        expect(screen.getByTestId('ally-level-names')).toHaveTextContent('Restricted');
        expect(screen.getByTestId('ally-incoming')).toHaveTextContent('1 · Members');
        expect(within(screen.getByTestId('ally-incoming')).getAllByText('Shared')).toHaveLength(2);
        expect(within(screen.getByTestId('ally-incoming')).getAllByText('Not shared')).toHaveLength(3);
        expect(within(screen.getByTestId('ally-sharing')).getAllByRole('switch')).toHaveLength(5);
        // Neither a roster nor a fleet crosses, so neither is read
        expect(screen.queryByTestId('partner-roster')).toBeNull();
        expect(h.asked.some((s) => s?.startsWith('link_partner_shares'))).toBe(false);
    });
    it('a switch sends the whole of what is shared', async () => {
        page(partner());
        fireEvent.click(screen.getByRole('switch', { name: /Intelligence reports/ }));
        await waitFor(() => expect(acts()).toEqual([['alliance:change_partner', { partnerId: A, channels: { reports: true, warrants: false, bulletins: false, operations: true, places: false } }]]));
    });
    it('links go to their addresses and nowhere else', () => {
        page(partner({ links: { rsi: 'A/../b', discord: 'x', web: 'javascript:alert(1)' } }));
        expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['https://robertsspaceindustries.com/orgs/A%2F..%2Fb', 'https://discord.gg/x']);
        for (const a of screen.getAllByRole('link')) expect(a.getAttribute('rel')).toContain('noopener');
    });
    it('without the right to sign nothing is changed, ended or resumed', () => {
        h.may.delete('alliance:sign');
        page(partner({ held: 'key' }), desk({ held: 1 }));
        expect(screen.queryAllByRole('switch')).toEqual([]);
        expect(screen.queryByRole('button', { name: /End alliance|Resume/ })).toBeNull();
    });
    it('without the right to manage no message is read', () => {
        h.may.delete('alliance:manage');
        page(partner());
        expect(h.asked.some((s) => s?.startsWith('link_partner_talk'))).toBe(false);
    });
    it('on hold it says why, and one press resumes it; not while myrsi.org asks which server this is', async () => {
        page(partner({ held: 'key' }), desk({ held: 1 }));
        expect(screen.getByTestId('ally-hold')).toHaveTextContent(/On hold\. This server has a new key\..*Nothing is sent until resumed\./);
        fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
        await waitFor(() => expect(acts()).toEqual([['alliance:resume_org', { partnerId: A }]]));
        cleanup();
        page(partner({ held: 'key' }), desk({ held: 1, paused: 'replaces' }));
        expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
    });
    it('ends after its name is typed, and takes back what was shared unless that is switched off', async () => {
        page(partner());
        fireEvent.click(screen.getByRole('button', { name: 'End alliance' }));
        expect(acts()).toEqual([]);
        expect(screen.getByText(/We can't confirm that it does/)).toBeInTheDocument();
        expect(within(screen.getByTestId('end-ally')).queryByRole('button', { name: 'End alliance' })).toBeNull();
        fireEvent.change(screen.getByTestId('end-ally-typed'), { target: { value: 'Lyra' } });
        fireEvent.click(within(screen.getByTestId('end-ally')).getByRole('button', { name: 'End alliance' }));
        await waitFor(() => expect(acts()).toEqual([['alliance:end_partner', { partnerId: A, takeBack: true }]]));
    });
    it('messages are plain text, and one that waits says so', async () => {
        h.talk = { messages: [{ id: '1', ours: false, by: 'Them', body: '<img src=x onerror=alert(1)>', at: '2949-01-01T00:00:00.000Z', sent: null }, { id: '2', ours: true, by: 'Jo', body: 'Hi', at: '2949-01-01T00:00:00.000Z', sent: 'waiting' }], notes: [] };
        page(partner({ unread: 1 }));
        const box = screen.getByTestId('ally-messages');
        expect(box).toHaveTextContent('<img src=x onerror=alert(1)>');
        expect(box.querySelector('img')).toBeNull();
        expect(box).toHaveTextContent('Not sent yet');
        fireEvent.change(within(box).getByLabelText('Message as your org'), { target: { value: 'Hello' } });
        fireEvent.click(within(box).getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(acts()).toEqual([['alliance:say_to_org', { partnerId: A, text: 'Hello' }]]));
        await waitFor(() => expect(within(box).getByLabelText('Message as your org')).toHaveValue(''));
    });
});

describe('the list', () => {
    it.each([['two_copies', /Another copy of this server/], ['update', /Update this server/], ['replaces', /replaces another one/], ['account', /suspended/], ['something new', /not taking this server's messages/]])('says why nothing passes: %s', (paused, words) => {
        render(<PartnersPage read={read(partner(), desk({ paused }))} onOpen={vi.fn()} />);
        expect(screen.getByTestId('ally-desk')).toHaveTextContent(words);
    });
    it('resumes all only for somebody who signs', () => {
        const all = vi.fn();
        render(<PartnersPage read={read(partner({ held: 'restored' }), desk({ held: 3, live: 3 }))} onOpen={vi.fn()} onResumeAll={all} />);
        expect(screen.getByTestId('ally-desk')).toHaveTextContent('3 alliances on hold');
        fireEvent.click(screen.getByRole('button', { name: 'Resume all' }));
        expect(all).toHaveBeenCalled();
        cleanup();
        render(<PartnersPage read={read(partner({ held: 'restored' }), desk({ held: 3, live: 3 }))} onOpen={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'Resume all' })).toBeNull();
    });
    it('is quiet while all is well', () => {
        render(<PartnersPage read={read(partner())} onOpen={vi.fn()} />);
        expect(screen.queryByTestId('ally-desk')).toBeNull();
        expect(screen.getByTestId('partner-row')).toHaveTextContent('Allied');
    });
});

describe('adding one', () => {
    const org = { id: ORG, name: 'Lyra', description: null, focus: [], recruitment: null, members: 12, rsi: null, discord: null, web: null };
    it('by name: searched, chosen, and only then asked', async () => {
        h.rpc.mockImplementation(async (a: string) => (a === 'alliance:find_orgs' ? { orgs: [org], after: null } : { partnerId: A }));
        const added = vi.fn();
        render(<PairDialog open desk={desk()} onClose={vi.fn()} onAdded={added} />);
        expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Org'), { target: { value: 'lyr' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search' }));
        fireEvent.click(await screen.findByRole('radio', { name: /Lyra/ }));
        fireEvent.change(screen.getByLabelText(/^Message/), { target: { value: 'Hi' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(added).toHaveBeenCalledWith(A));
        expect(acts()).toEqual([['alliance:find_orgs', { words: 'lyr', after: null }], ['alliance:ask_org', { orgId: ORG, name: 'Lyra', message: 'Hi' }]]);
    });
    it('by an invitation, which is a secret', async () => {
        h.rpc.mockResolvedValue({ partnerId: A });
        render(<PairDialog open desk={desk()} onClose={vi.fn()} onAdded={vi.fn()} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Invitation' }));
        const box = screen.getByLabelText('Invitation code or link');
        expect(box).toHaveAttribute('data-capture', 'secret');
        fireEvent.change(box, { target: { value: 'a-code' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(acts()).toEqual([['alliance:ask_org', { code: 'a-code', message: '' }]]));
    });
    it('a search that fails is said, never drawn as nothing found', async () => {
        h.rpc.mockRejectedValue(new Error('Too many searches. Wait a minute.'));
        render(<PairDialog open desk={desk()} onClose={vi.fn()} onAdded={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Search' }));
        expect(await screen.findByText('Too many searches. Wait a minute.')).toBeInTheDocument();
        expect(screen.queryByText('No results')).toBeNull();
    });
    it.each([['link', /not connected to myrsi\.org/], ['off', /are off/], ['update', /update-16\.1\.sql/]] as const)('while it is "%s" a partner with its own server is offered, and the other says what is missing', (state, words) => {
        render(<PairDialog open desk={desk({ state })} onClose={vi.fn()} onAdded={vi.fn()} />);
        expect(screen.getByLabelText(/Their address/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: 'On myrsi.org' }));
        expect(screen.getByTestId('ask-org-not-yet')).toHaveTextContent(words);
        expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
    });
});
