// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { agoWords, deskHalves, noEamWords, quietCounts } from '../components/views/broadcasts/deskModel';
import { audienceWord, noticeIsUp, splitNotices } from '../lib/orgNotices';
import { AnnouncementType, type Announcement } from '../types';

// =============================================================================
// The Broadcasts desk's pure rules: which half a viewer is drawn (each for its own permission, a Client never), the
// quiet panel's words and counts (never a 0 for "could not count"), and the notices' up now / came down split (every
// notice in exactly one list).
// =============================================================================

const ctx = (perms: string[], isClient = false) => ({ hasPermission: (p: string) => perms.includes(p), isClient });

describe('deskHalves', () => {
    it('each half for its own permission; neither for anyone else; a Client never, whatever they hold', () => {
        expect(deskHalves(ctx(['admin:broadcast:eam']))).toEqual({ eam: true, notices: false });
        expect(deskHalves(ctx(['admin:config:notices']))).toEqual({ eam: false, notices: true });
        expect(deskHalves(ctx(['admin:broadcast:eam', 'admin:config:notices']))).toEqual({ eam: true, notices: true });
        expect(deskHalves(ctx(['user:receive:eam', 'admin:access', 'radio:manage']))).toEqual({ eam: false, notices: false });
        expect(deskHalves(ctx(['admin:broadcast:eam', 'admin:config:notices'], true))).toEqual({ eam: false, notices: false });
    });
});

describe('the quiet panel', () => {
    const now = Date.parse('2026-10-05T12:00:00Z');
    it('says how long ago in words', () => {
        expect(agoWords('2026-10-05T11:59:30Z', now)).toBe('just now');
        expect(agoWords('2026-10-05T11:59:00Z', now)).toBe('1 minute ago');
        expect(agoWords('2026-10-05T11:48:00Z', now)).toBe('12 minutes ago');
        expect(agoWords('2026-10-05T07:00:00Z', now)).toBe('5 hours ago');
        expect(agoWords('2026-10-04T11:00:00Z', now)).toBe('1 day ago');
        expect(agoWords('2026-10-02T09:00:00Z', now)).toBe('3 days ago');
        expect(agoWords('2026-10-06T09:00:00Z', now)).toBe('just now');
        expect(agoWords('not a time', now)).toBe('');
    });

    it('counts reached, acknowledged and not acknowledged; an uncounted acknowledgement leaves both out, never a 0', () => {
        expect(quietCounts({ recipients: 41, acknowledged: 38 })).toEqual({ reached: 41, acknowledged: 38, notAcknowledged: 3 });
        expect(quietCounts({ recipients: 41, acknowledged: null })).toEqual({ reached: 41, acknowledged: null, notAcknowledged: null });
        expect(quietCounts({ recipients: 2, acknowledged: 5 }).notAcknowledged).toBe(0);
    });

    it('an empty log says since when, or its 90 days', () => {
        expect(noEamWords('14 Sep')).toBe('No emergency message has been sent since 14 Sep.');
        expect(noEamWords(null)).toBe('No emergency message has been sent in the last 90 days.');
    });
});

describe('the notices split', () => {
    const now = Date.parse('2026-10-05T12:00:00Z');
    const n = (id: string, publishDate: string, expiryDate?: string): Announcement => ({
        id, title: id, body: '', author: 'A', type: AnnouncementType.Information, audience: ['Member'], publishDate, expiryDate,
    });

    it('up: no expiry or one still ahead; down: one whose time has come (a take-down sets it to now)', () => {
        expect(noticeIsUp({}, now)).toBe(true);
        expect(noticeIsUp({ expiryDate: '2026-10-05T12:00:01Z' }, now)).toBe(true);
        expect(noticeIsUp({ expiryDate: '2026-10-05T12:00:00.000Z' }, now)).toBe(false);
        expect(noticeIsUp({ expiryDate: '2026-10-01T00:00:00Z' }, now)).toBe(false);
    });

    it('every notice lands in exactly one list: up now newest posted first, past the latest to come down first', () => {
        const list = [
            n('a', '2026-10-01'), n('b', '2026-10-04', '2026-10-09T00:00:00Z'), null,
            n('c', '2026-09-01', '2026-09-20T00:00:00Z'), n('d', '2026-09-25', '2026-10-05T12:00:00.000Z'), n('e', '2026-10-03'),
        ];
        const { up, past } = splitNotices(list, now);
        expect(up.map((x) => x.id)).toEqual(['b', 'e', 'a']);
        expect(past.map((x) => x.id)).toEqual(['d', 'c']);
    });

    it('audience words as the desk shows them; anything else as stored', () => {
        expect(['Member', 'Client', 'Admin', 'Login Screen', 'Dispatcher', 'Quartermaster'].map(audienceWord))
            .toEqual(['Members', 'Clients', 'Admins', 'Sign-in screen', 'Dispatchers', 'Quartermaster']);
    });
});
