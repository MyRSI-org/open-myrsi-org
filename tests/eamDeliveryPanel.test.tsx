import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, fireEvent, cleanup } from '@testing-library/react';
import { FakeEamServer, person, thread, uuid } from './fixtures/eamFakeServer';

// =============================================================================
// "Who didn't get it", the real panel over the real api service, against a fake of the server's
// `eam_delivery` read (tests/fixtures/eamFakeServer.ts). What this pins.
//   - four EXACT counts from the server (never a page's), the not-reached rows first;
//   - Past a page, "Show more" reads the next keyset page with the cursor as written.
//   - "On a net?" only when the server says the viewer may read it; "Call them on voice." with it;
//   - re-read every 10 s ONLY while the message is live AND the tab is visible, never once it ended;
//   - "As of" (the kit Freshness); a failed read, an unreadable answer and a failed later read are
//     each said; everyone acknowledged is its own line;
//   - no time on any row: a structural check on the rendered rows.
//   - the transport lines, the push count only when every row is on screen.
// =============================================================================

/** The viewer's date preferences (their timezone; a preset the EAM's own clock ignores). */
const viewer = vi.hoisted(() => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } as { timezone: string; dateFormat: string } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, name: 'Kael Drexler' } }),
    useFormatDate: () => ({ prefs: viewer.prefs }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => null,
    default: ({ person: p, link }: { person?: { name: string } | null; link?: string }) => <span data-chip="" data-link={link ?? ''}>{p?.name ?? ''}</span>,
}));

const EamDeliveryPanel = (await import('../components/views/broadcasts/EamDeliveryPanel')).default;
const { DELIVERY_POLL_MS } = await import('../components/views/broadcasts/EamDeliveryPanel');

let server: FakeEamServer;
let visibility: DocumentVisibilityState = 'visible';

const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
    await act(async () => { vi.advanceTimersByTime(ms); });
    await flush();
};
const setVisible = async (state: DocumentVisibilityState) => {
    visibility = state;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
};

/** The names in the table, in order. */
const names = () => within(screen.getByRole('table', { name: 'Still out there' })).queryAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('[data-chip]')?.textContent ?? '');
const tile = (label: string) => screen.getByText(label, { selector: 'div' }).parentElement as HTMLElement;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-10-02T20:05:00Z'));
    server = new FakeEamServer();
    vi.stubGlobal('fetch', vi.fn(server.fetch));
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    viewer.prefs = { timezone: 'UTC', dateFormat: 'iso_24h' };
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

const ID = uuid(1);
const show = async (eamId = ID) => {
    render(<EamDeliveryPanel eamId={eamId} />);
    await flush();
};

describe('the counts and the rows', () => {
    beforeEach(() => {
        server.threads = [thread(1, { headline: 'Break off and RTB.' }, [
            person(5, 'not_reached'), person(3, 'not_reached'),
            person(9, 'delivered'), person(4, 'seen'), person(8, 'seen'),
            person(11, 'acknowledged'), person(12, 'acknowledged'), person(13, 'acknowledged'),
        ])];
    });

    it('four tiles carry the server\'s exact counts, with their sub-lines', async () => {
        await show();
        expect(tile('Acknowledged')).toHaveTextContent('Acknowledged3Tapped it themselves');
        expect(tile('Seen, not acknowledged')).toHaveTextContent('Seen, not acknowledged2App open and focused');
        expect(tile('Delivered only')).toHaveTextContent('Delivered only1No sign they saw it');
        expect(tile('Not reached')).toHaveTextContent('Not reached2Named below');
        // The not-reached figure wears the alert token (the EAM's status word), nothing else does.
        expect(tile('Not reached').querySelector('.text-alert')).toHaveTextContent('2');
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^EAM .+ · Break off and RTB\.$/);
        // The panel's eyebrow is its header's: the org's accent (the card-header rule).
        expect(screen.getByText("Who didn't get it").className).toMatch(/\btext-accent\b/);
    });

    it('A wing message wears "Wing: {unit}" in the kit tag, and says it was not posted to Discord', async () => {
        server.threads = [thread(1, { headline: 'Regroup.', discord: 'not_set', reach: { kind: 'wing', unitName: 'Alpha' } }, [person(5, 'not_reached')])];
        await show();
        expect(screen.getByTestId('eam-delivery-wing')).toHaveTextContent('Wing: Alpha');
        expect(screen.getByTestId('eam-transport-lines')).toHaveTextContent('Not posted to Discord: this went to one wing.');
        expect(screen.getByTestId('eam-transport-lines')).not.toHaveTextContent("Discord isn't set up.");
    });

    it('An everyone message wears no wing tag', async () => {
        await show();
        expect(screen.queryByTestId('eam-delivery-wing')).toBeNull();
    });

    it("the heading names the message by the EAM's own clock: 24-hour in the viewer's zone, whatever date format they chose", async () => {
        viewer.prefs = { timezone: 'America/Chicago', dateFormat: 'compact_12h' };
        await show();
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('EAM 14:00 · Break off and RTB.');
    });

    it('not reached first; the rest wait behind "Show all" with the \'s tail, and it opens without a read', async () => {
        await show();
        expect(names()).toEqual(['Member 3', 'Member 5']);
        expect(screen.getByText('All 2 not reached are named. 3 more: 1 delivered only, 2 seen.')).toBeInTheDocument();
        const reads = server.deliveryReads();
        fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
        await flush();
        expect(names()).toEqual(['Member 3', 'Member 5', 'Member 9', 'Member 4', 'Member 8']);
        expect(server.deliveryReads()).toBe(reads);
        expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
    });

    it('"Show all" goes once everyone is on screen: focus goes to the table it opened, never to the page', async () => {
        await show();
        const showAll = screen.getByRole('button', { name: 'Show all 5' });
        showAll.focus();
        fireEvent.click(showAll);
        await flush();
        expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Still out there' }));
    });

    it('people open their records here, and are named without a link where the panel sits inside a dialog', async () => {
        await show();
        const links = () => Array.from(document.querySelectorAll('[data-chip]')).map((c) => c.getAttribute('data-link'));
        expect(links().length).toBeGreaterThan(1);
        expect(new Set(links())).toEqual(new Set(['record']));
        cleanup();
        render(<EamDeliveryPanel eamId={ID} personLink="none" />);
        await flush();
        expect(links().length).toBeGreaterThan(1);
        expect(new Set(links())).toEqual(new Set(['none']));
    });

    it('each row says its state and why, in the transports\' words', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
        await flush();
        const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('Not reached');
        expect(rows[0]).toHaveTextContent('No push device.');
        expect(rows[2]).toHaveTextContent('Delivered only');
        expect(rows[2]).toHaveTextContent('Push accepted. No sign they saw it.');
        expect(rows[3]).toHaveTextContent('Seen');
        expect(rows[3]).toHaveTextContent('Saw it in an open tab. Not acknowledged.');
    });

    it('no time on any row: no <time>, no clock reading, in the whole table', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
        await flush();
        const table = screen.getByRole('table');
        expect(table.querySelector('time')).toBeNull();
        expect(table.textContent).not.toMatch(/\d{1,2}:\d{2}/);
        expect(table.textContent).not.toMatch(/\bago\b|\bminutes?\b|\bseconds?\b/i);
    });

    it('one not reached reads in the singular', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached'), person(9, 'delivered')])];
        await show();
        expect(screen.getByText('The 1 not reached is named. 1 more: 1 delivered only.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Show all 2' })).toBeInTheDocument();
    });

    it("A joint operation's allied guest is a row by their negative key, named in plain text with no chip", async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached'), person(-73_000_000_001, 'not_reached', { name: 'Allied guest' })])];
        await show();
        const guest = screen.getByText('Allied guest');
        expect(guest.closest('[data-chip]')).toBeNull();
        expect(guest.tagName).toBe('SPAN');
        expect(screen.getByText('Member 5').closest('[data-chip]')).not.toBeNull();
        expect(screen.queryByText('Try again')).toBeNull();
    });
});

describe('keyset paging', () => {
    beforeEach(() => {
        server.threads = [thread(1, {}, Array.from({ length: 250 }, (_, i) => person(i + 1, 'not_reached')))];
    });

    it('the counts are the server\'s, not a page\'s; "Show more" asks for the page after, with the cursor as written', async () => {
        server.threads[0].recipients.push(person(900, 'seen'));
        await show();
        expect(tile('Not reached')).toHaveTextContent('Not reached250');
        expect(names()).toHaveLength(100);
        // Not every not-reached row is on screen, so nothing collapses and nothing claims they are
        // all named: "Show more" reads on.
        expect(screen.queryByText(/not reached (are|is) named/)).toBeNull();
        expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        const second = server.calls[server.calls.length - 1];
        expect(new URL(second, 'http://x').searchParams.get('after')).toBe('0:100');
        expect(new URL(second, 'http://x').searchParams.get('id')).toBe(ID);
        expect(names()).toHaveLength(200);
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        // Every not-reached row is on screen now: the seen one waits behind "Show all".
        expect(names()).toHaveLength(250);
        expect(names()[249]).toBe('Member 250');
        expect(screen.getByText('All 250 not reached are named. 1 more: 1 seen.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Show all 251' }));
        await flush();
        expect(names()).toHaveLength(251);
        expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
    });

    it('a re-read keeps every page on screen: it walks them again from the start, cursor by cursor', async () => {
        server.threads[0].entry = { ...server.threads[0].entry, live: true };
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        expect(names()).toHaveLength(200);
        const before = server.deliveryReads();
        await advance(DELIVERY_POLL_MS);
        expect(names()).toHaveLength(200);
        const walk = server.calls.slice(-2).map((c) => new URL(c, 'http://x').searchParams.get('after'));
        expect(server.deliveryReads()).toBe(before + 2);
        expect(walk).toEqual([null, '0:100']);
    });

    it('an answer about another message is not this panel\'s: a failure, never its rows', async () => {
        server.threads.push(thread(2, { headline: 'Someone else.' }, [person(901, 'not_reached')]));
        server.deliveryFailures = ['other'];
        await show();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
        expect(screen.queryByText('Member 901')).toBeNull();
    });

    /** Holds the next `eam_delivery` read once armed, until released (a read still out on the wire). */
    function gateDelivery() {
        const gate: { armed: boolean; release: (() => void) | null } = { armed: false, release: null };
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            if (gate.armed && String(input).includes('subset=eam_delivery')) {
                gate.armed = false;
                await new Promise<void>((resolve) => { gate.release = resolve; });
            }
            return server.fetch(input);
        }));
        return gate;
    }

    it('"Show more" pressed while a poll\'s re-read is out never stops the poll, and the page it brought stays', async () => {
        server.threads[0].entry = { ...server.threads[0].entry, live: true };
        const gate = gateDelivery();
        await show();
        // The poll's re-read goes out and is held on the wire…
        gate.armed = true;
        await advance(DELIVERY_POLL_MS);
        expect(gate.release).not.toBeNull();
        // …while the reader asks for the next page, which lands first.
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        expect(names()).toHaveLength(200);
        // The held re-read answers. Its pages are one short: it walks again at the new length.
        gate.release?.();
        await flush();
        expect(names()).toHaveLength(200);
        // The poll goes on, every 10 s, while the message is live and on screen.
        const settled = server.deliveryReads();
        await advance(DELIVERY_POLL_MS);
        expect(server.deliveryReads()).toBe(settled + 2);
        await advance(DELIVERY_POLL_MS);
        expect(server.deliveryReads()).toBe(settled + 4);
        expect(names()).toHaveLength(200);
    });

    it('a page that answers after a re-read replaced the list is read again after what is shown now: no row skipped, none twice', async () => {
        server.threads[0].entry = { ...server.threads[0].entry, live: true };
        const gate = gateDelivery();
        await show();
        // "Show more" goes out (after 0:100) and is held on the wire.
        gate.armed = true;
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        // Meanwhile ten members acknowledge and the poll re-reads: page one is now members 11–110.
        for (const r of server.threads[0].recipients.slice(0, 10)) r.ackedRev = 1;
        await advance(DELIVERY_POLL_MS);
        expect(names()[0]).toBe('Member 11');
        // The held page (101–200) followed a list that is gone: the page after what is shown is read instead.
        gate.release?.();
        await flush();
        expect(new URL(server.calls[server.calls.length - 1], 'http://x').searchParams.get('after')).toBe('0:110');
        expect(names()).toHaveLength(200);
        expect(names()[0]).toBe('Member 11');
        expect(names()[199]).toBe('Member 210');
    });

    it('a page that failed is said, and Try again asks for the same page', async () => {
        await show();
        server.deliveryFailures = [503];
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        expect(names()).toHaveLength(100);
        expect(screen.getByText("Couldn't load who got it.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await flush();
        expect(new URL(server.calls[server.calls.length - 1], 'http://x').searchParams.get('after')).toBe('0:100');
        expect(names()).toHaveLength(200);
    });
});

describe('"On a net?" is the server\'s to grant', () => {
    const live = () => thread(1, { live: true }, [person(5, 'not_reached', { net: { state: 'on', label: 'Rescue 1' } }), person(6, 'not_reached')]);

    it('readable: the column, "Yes · {net}", and "Call them on voice."', async () => {
        server.threads = [live()];
        server.netsReadable = true;
        await show();
        const table = screen.getByRole('table');
        expect(within(table).getByRole('columnheader', { name: 'On a net?' })).toBeInTheDocument();
        const rows = within(table).getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('Yes · Rescue 1');
        expect(rows[0]).toHaveTextContent('No push device. Call them on voice.');
        expect(rows[1]).toHaveTextContent('No');
        expect(rows[1]).not.toHaveTextContent('Call them on voice.');
    });

    it('not readable: no column at all, never an empty one, and no voice suffix', async () => {
        server.threads = [live()];
        server.netsReadable = false;
        await show();
        const table = screen.getByRole('table');
        expect(within(table).queryByRole('columnheader', { name: 'On a net?' })).toBeNull();
        expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Still out there', 'State', 'Why']);
        expect(table).not.toHaveTextContent('Call them on voice.');
    });
});

describe('the poll: every 10 s while live and on screen, never after', () => {
    beforeEach(() => {
        server.threads = [thread(1, { live: true }, [person(5, 'not_reached'), person(6, 'acknowledged')])];
    });

    it('asks again 10 s after each read, and the "As of" follows', async () => {
        await show();
        expect(server.deliveryReads()).toBe(1);
        expect(screen.getByText('As of')).toBeInTheDocument();
        await advance(DELIVERY_POLL_MS - 100);
        expect(server.deliveryReads()).toBe(1);
        await advance(100);
        expect(server.deliveryReads()).toBe(2);
        await advance(DELIVERY_POLL_MS);
        expect(server.deliveryReads()).toBe(3);
    });

    it('picks up what changed: an acknowledgement moves a member out of the list', async () => {
        await show();
        expect(names()).toEqual(['Member 5']);
        (server.find(ID)?.recipients[0] as { ackedRev: number | null }).ackedRev = 1;
        await advance(DELIVERY_POLL_MS);
        expect(screen.getByTestId('eam-all-acknowledged')).toHaveTextContent('Everyone has acknowledged.');
        expect(tile('Acknowledged')).toHaveTextContent('Acknowledged2');
    });

    it('stops for good once the message ends', async () => {
        await show();
        const t = server.find(ID);
        if (t) t.entry = { ...t.entry, live: false };
        await advance(DELIVERY_POLL_MS);
        expect(server.deliveryReads()).toBe(2);
        await advance(DELIVERY_POLL_MS * 6);
        expect(server.deliveryReads()).toBe(2);
    });

    it('a message that was never live is read once', async () => {
        server.threads = [thread(1, { live: false }, [person(5, 'not_reached')])];
        await show();
        await advance(DELIVERY_POLL_MS * 5);
        expect(server.deliveryReads()).toBe(1);
    });

    it('a hidden tab is not polled; back on screen, it asks at once', async () => {
        await show();
        await setVisible('hidden');
        await advance(DELIVERY_POLL_MS * 4);
        expect(server.deliveryReads()).toBe(1);
        await setVisible('visible');
        // Overdue: asked on the next tick, not 10 s later.
        await advance(0);
        expect(server.deliveryReads()).toBe(2);
    });

    it('back on screen before it is due, it waits out the rest of the 10 s', async () => {
        await show();
        await advance(4_000);
        await setVisible('hidden');
        await setVisible('visible');
        await advance(5_900);
        expect(server.deliveryReads()).toBe(1);
        await advance(100);
        expect(server.deliveryReads()).toBe(2);
    });

    it('a poll that failed keeps the list on screen and says so; the next one recovers', async () => {
        await show();
        server.deliveryFailures = [500];
        await advance(DELIVERY_POLL_MS);
        expect(names()).toEqual(['Member 5']);
        // Said politely beside the list (it is not the panel failing): the rows on screen stay.
        expect(screen.getByText("Couldn't load who got it.").closest('[role="status"]')).not.toBeNull();
        await advance(DELIVERY_POLL_MS);
        expect(screen.queryByText("Couldn't load who got it.")).toBeNull();
    });
});

describe('the other states', () => {
    it('loading is a skeleton, busy, with no figure', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        render(<EamDeliveryPanel eamId={ID} />);
        expect(screen.getByLabelText('Loading who got it')).toHaveAttribute('aria-busy', 'true');
        expect(screen.queryByText('Not reached')).toBeNull();
        await flush();
        expect(screen.queryByLabelText('Loading who got it')).toBeNull();
    });

    it('everyone acknowledged: one line, no table', async () => {
        server.threads = [thread(1, {}, [person(5, 'acknowledged'), person(6, 'acknowledged')])];
        await show();
        expect(screen.getByTestId('eam-all-acknowledged')).toHaveTextContent('Everyone has acknowledged.');
        expect(screen.queryByRole('table')).toBeNull();
    });

    it('a failed first read is said, with Try again; nothing claims an empty list', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        server.deliveryFailures = [500];
        await show();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
        expect(screen.queryByText('Everyone has acknowledged.')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await flush();
        expect(names()).toEqual(['Member 5']);
    });

    it('a page with a row that is not a row is unreadable whole: nothing of it is drawn', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        server.deliveryFailures = ['bad-row'];
        await show();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
        expect(screen.queryByText('Not a row')).toBeNull();
        expect(screen.queryByText('Member 5')).toBeNull();
    });

    it('an unreadable answer is a failure, never "everyone has acknowledged"', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        server.deliveryFailures = ['unreadable'];
        await show();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
        expect(screen.queryByText('Everyone has acknowledged.')).toBeNull();
        expect(screen.queryByRole('table')).toBeNull();
    });

    it("a message that is not there (pruned, foreign) says the server's one 404 in words, with nothing to try again", async () => {
        await show(uuid(99));
        expect(screen.getByRole('alert')).toHaveTextContent('That message is no longer available.');
        expect(screen.queryByText("Couldn't load who got it.")).toBeNull();
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(screen.queryByRole('table')).toBeNull();
        expect(server.calls.some((c) => c.includes(`id=${uuid(99)}`))).toBe(true);
    });

    it('a server failure is never taken for "no longer available": a 500 or a 403 offers Try again', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        for (const status of [500, 403]) {
            server.deliveryFailures = [status];
            await show();
            expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
            expect(screen.queryByText('That message is no longer available.')).toBeNull();
            expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
            cleanup();
        }
    });

    it('an id that is not a message id is never sent unshaped', async () => {
        render(<EamDeliveryPanel eamId="../../etc" />);
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load who got it.");
        expect(server.calls.some((c) => c.includes('etc'))).toBe(false);
    });

    it('the footnote says who can read this and for how long', async () => {
        server.threads = [thread(1, {}, [person(5, 'not_reached')])];
        await show();
        expect(screen.getByText('Kept 90 days with this message. Only people who can send emergency messages can read it.')).toBeInTheDocument();
    });
});

describe('the transport lines', () => {
    it('a failed Discord post, and the failed pushes once every row is on screen', async () => {
        server.threads = [thread(1, { discord: 'failed' }, [person(5, 'not_reached', { push: 'failed' }), person(6, 'not_reached')])];
        await show();
        const lines = screen.getByTestId('eam-transport-lines');
        expect(lines).toHaveTextContent('Discord post failed.');
        expect(lines).toHaveTextContent('1 push failed.');
    });

    it('Discord not set up is said as such', async () => {
        server.threads = [thread(1, { discord: 'not_set' }, [person(5, 'not_reached')])];
        await show();
        expect(screen.getByTestId('eam-transport-lines')).toHaveTextContent("Discord isn't set up.");
    });

    it('pushes are not counted from a list that is not all on screen (no partial count dressed as the whole)', async () => {
        server.threads = [thread(1, { discord: 'posted' }, Array.from({ length: 150 }, (_, i) => person(i + 1, 'not_reached', { push: 'failed' })))];
        await show();
        expect(screen.queryByTestId('eam-transport-lines')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        await flush();
        expect(screen.getByTestId('eam-transport-lines')).toHaveTextContent('150 pushes failed.');
    });
});
