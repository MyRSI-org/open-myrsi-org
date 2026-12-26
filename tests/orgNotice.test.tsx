import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { AnnouncementType, type Announcement } from '../types';
import { OrgNotice, OrgNoticeGroup, type OrgNoticeData } from '../components/shared/ui';
import {
    cleanNoticeKindAndAudience, comesDownOf, expiryFor, noticeAudiencesOf, noticeAudiencesOfTier, noticeDateWords, noticeKind,
    noticeReachesReader, noticeReachesTier, noticesForReader,
    noticeTimeWords, untilWords, DAY_MS, NOTICE_BODY_MAX, NOTICE_TITLE_MAX,
} from '../lib/orgNotices';
import { fromZonedDatetimeValue, toZonedDatetimeValue } from '../lib/time';

// =============================================================================
// The org's notice (Broadcasts, the org's quiet voice): the kit OrgNotice / OrgNoticeGroup every place an announcement
// shows (member home, client home, the sign-in door, the console list), and the rules lib/orgNotices holds for them.
//   - the kind: Information is the plain notice (no chip, no edge); Warning a warn chip and edge; Danger reads
//     "Urgent", a risk chip and edge. A notice never moves, never wears the alert hue, never carries the VoiceMark;
//   - signed: "Posted by {author} · {date}", or by the ORG (the door, the client home), which never reads the author;
//   - three lines and Read all (aria-expanded); "Up until {when}" in the reader's words, never "EXPIRES IN";
//   - the group: one panel, "From {org}", "{n} up now", three shown and "Show {n} more" in place;
//   - the audience rule, on what the reader holds (Admins also get the Members' notices), and the server's caps
//     as one pair of constants.
// =============================================================================

const NOW = Date.parse('2026-10-05T12:00:00Z'); // a Monday
const HOUR = 3_600_000;
const UTC = { timezone: 'UTC', dateFormat: 'iso_24h' };
const at = (ms: number) => new Date(NOW + ms).toISOString();

const notice = (over: Partial<OrgNoticeData> = {}): OrgNoticeData => ({
    id: 'n1',
    title: 'Stanton storm season',
    body: 'Expect slower response times near Crusader until Friday.',
    author: 'Kael Drexler',
    type: AnnouncementType.Information,
    publishDate: '2026-10-03T09:00:00Z',
    ...over,
});

afterEach(cleanup);

const card = (over: Partial<OrgNoticeData> = {}, props: Partial<React.ComponentProps<typeof OrgNotice>> = {}) =>
    render(<OrgNotice notice={notice(over)} orgName="Jim's Rescue" prefs={UTC} now={NOW} {...props} />);

describe('the kind: the chip, the edge and the words', () => {
    it.each([
        [AnnouncementType.Information, null, null, 'notice'],
        [AnnouncementType.Warning, 'Warning', 'warn', 'warning'],
        [AnnouncementType.Danger, 'Urgent', 'risk', 'urgent'],
    ] as const)('%s', (type, word, tone, dataKind) => {
        const { container } = card({ type });
        const row = container.querySelector('[data-org-notice]') as HTMLElement;
        expect(row).toHaveAttribute('data-kind', dataKind);
        const edge = row.querySelector('[data-notice-edge]');
        if (word === null) {
            expect(edge).toBeNull();
            expect(row.textContent).not.toMatch(/Information|Notice\b/);
        } else {
            expect(edge).toHaveClass(`bg-${tone}`, 'w-[3px]');
            expect(screen.getByText(word)).toHaveClass(`text-${tone}`);
        }
        // The stored enum never shows.
        expect(row.textContent).not.toMatch(/Danger|Information/);
    });

    it('Urgent never animates, never wears the alert hue, never carries the emergency message mark', () => {
        const { container } = card({ type: AnnouncementType.Danger, expiryDate: at(2 * HOUR), body: 'x'.repeat(400) });
        const classes = [...container.querySelectorAll('*')].map((el) => el.getAttribute('class') ?? '').join(' ');
        expect(classes).not.toMatch(/animate-|pulse|sf-wait|sf-enter/);
        expect(classes).not.toMatch(/(?:^|\s)(?:text|bg|border)-alert/);
        expect(container.querySelector('[data-voice]')).toBeNull();
    });

    it('noticeKind maps the stored enum to the card words, an unknown kind to the plain notice', () => {
        expect(noticeKind(AnnouncementType.Danger)).toEqual({ word: 'Urgent', tone: 'risk' });
        expect(noticeKind(AnnouncementType.Warning)).toEqual({ word: 'Warning', tone: 'warn' });
        expect(noticeKind(AnnouncementType.Information)).toEqual({ word: 'Notice', tone: null });
        expect(noticeKind('Something else')).toEqual({ word: 'Notice', tone: null });
    });
});

describe('who signs it', () => {
    it('a member reads the poster: "Posted by {author} · {date}" in the reader\'s format, never the v15 AUTH line', () => {
        const { container } = card();
        const signed = container.querySelector('[data-signed-line]') as HTMLElement;
        expect(signed).toHaveTextContent('Posted by Kael Drexler · 2026-10-03');
        expect(container.textContent).not.toMatch(/AUTH/);
    });

    it('signed by the org (the door, the client home): only when it was posted (the group already says From {org}), and the author is never printed even when present', () => {
        const { container } = card({ author: 'Mira Sovik' }, { signedBy: 'org' });
        expect(container.querySelector('[data-signed-line]')?.textContent).toBe('Posted 2026-10-03');
        expect(container.textContent).not.toMatch(/Mira Sovik|Jim's Rescue/);
    });

    it('a notice not yet posted (the composer\'s preview) reads "today"', () => {
        const { container } = card({ publishDate: undefined });
        expect(container.querySelector('[data-signed-line]')).toHaveTextContent('Posted by Kael Drexler · today');
    });
});

describe('dates read the way people say them, in the reader\'s clock', () => {
    const COMPACT = { timezone: 'UTC', dateFormat: 'compact_12h' };

    it('the default format: "3 Oct" this year with no leading zero, the year only for another year, "6:00 pm"', () => {
        expect(noticeDateWords('2026-10-03T09:00:00Z', NOW, COMPACT)).toBe('3 Oct');
        expect(noticeDateWords('2025-12-28T09:00:00Z', NOW, COMPACT)).toBe('28 Dec 2025');
        expect(noticeTimeWords('2026-10-09T18:00:00Z', COMPACT)).toBe('6:00 pm');
        expect(untilWords('2026-10-09T18:00:00Z', NOW, COMPACT)).toBe('Fri 6:00 pm');
        expect(untilWords('2026-10-11T22:00:00Z', NOW, COMPACT)).toBe('11 Oct, 10:00 pm');
        const { container } = card({}, { prefs: COMPACT });
        expect(container.querySelector('[data-signed-line]')).toHaveTextContent('Posted by Kael Drexler · 3 Oct');
    });

    it('the US format puts the month first; the 24-hour and ISO formats keep their numbers', () => {
        expect(noticeDateWords('2026-10-03T09:00:00Z', NOW, { timezone: 'UTC', dateFormat: 'us_12h' })).toBe('Oct 3');
        expect(noticeTimeWords('2026-10-09T18:00:00Z', { timezone: 'UTC', dateFormat: 'us_12h' })).toMatch(/^6:00\sPM$/);
        expect(noticeDateWords('2026-10-03T09:00:00Z', NOW, UTC)).toBe('2026-10-03');
        expect(untilWords('2026-10-09T18:00:00Z', NOW, { timezone: 'UTC', dateFormat: 'de_24h' })).toBe('Fri 18:00');
    });

    it('the day is the reader\'s own: late on the 3rd in UTC is the 4th in Tokyo', () => {
        expect(noticeDateWords('2026-10-03T20:00:00Z', NOW, { timezone: 'Asia/Tokyo', dateFormat: 'compact_12h' })).toBe('4 Oct');
    });
});

describe('the console row: the card without its head', () => {
    it('head={false} draws no headline and no chip, the rest of the card stays', () => {
        const { container } = card({ type: AnnouncementType.Warning, expiryDate: at(3 * HOUR) }, { head: false });
        expect(container.querySelector('h1, h2, h3, h4, h5, h6')).toBeNull();
        expect(container.textContent).not.toMatch(/Warning|Stanton storm season/);
        expect(container.querySelector('[data-notice-edge]')).toHaveClass('bg-warn');
        expect(container.querySelector('[data-notice-body]')).toHaveTextContent('Expect slower response times');
        expect(container.querySelector('[data-signed-line]')).toHaveTextContent('Posted by Kael Drexler');
    });

    it('the chip drops under the headline in a narrow container, beside it from 420px', () => {
        const { container } = card({ type: AnnouncementType.Danger });
        expect(container.querySelector('[data-org-notice]')).toHaveClass('@container');
        const headRow = container.querySelector('[data-org-notice] h3')?.parentElement as HTMLElement;
        expect(headRow).toHaveClass('flex-col', '@min-[420px]:flex-row');
    });
});

describe('Read all', () => {
    it('a long body is clamped to three lines with Read all, which toggles aria-expanded and the clamp', () => {
        const { container } = card({ body: 'Long words. '.repeat(40) });
        const body = container.querySelector('[data-notice-body]') as HTMLElement;
        expect(body).toHaveClass('line-clamp-3');
        const button = screen.getByRole('button', { name: 'Read all' });
        expect(button).toHaveAttribute('aria-expanded', 'false');
        expect(button).toHaveAttribute('aria-controls', body.id);
        fireEvent.click(button);
        expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
        expect(body).not.toHaveClass('line-clamp-3');
        fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
        expect(body).toHaveClass('line-clamp-3');
    });

    it('a short body offers nothing to open', () => {
        card({ body: 'Two per pilot.' });
        expect(screen.queryByRole('button', { name: 'Read all' })).toBeNull();
    });
});

describe('when it comes down', () => {
    it.each([
        ['later today', 3 * HOUR, /^Up until today 15:00$/],
        ['within the week', 4 * 24 * HOUR + 6 * HOUR, /^Up until Fri 18:00$/],
        ['past the week', 10 * 24 * HOUR, /^Up until 2026-10-15 12:00$/],
        ['already passed', -HOUR, /^Came down 2026-10-05 11:00$/],
    ])('%s', (_label, offset, words) => {
        const { container } = card({ expiryDate: at(offset) });
        expect(container.querySelector('[data-notice-until]')?.textContent).toMatch(words);
        expect(container.textContent).not.toMatch(/EXPIRES|EXPIRED/);
    });

    it('no expiry draws no line', () => {
        const { container } = card();
        expect(container.querySelector('[data-notice-until]')).toBeNull();
    });

    it('untilWords reads the reader\'s zone for "today"', () => {
        // 23:30 UTC is the next day in Tokyo.
        const late = new Date(Date.parse('2026-10-05T23:30:00Z')).toISOString();
        expect(untilWords(late, NOW, UTC)).toBe('today 23:30');
        expect(untilWords(late, NOW, { timezone: 'Asia/Tokyo', dateFormat: 'iso_24h' })).toBe('Tue 08:30');
    });
});

describe('the group', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => notice({ id: `n${i}`, title: `Notice ${i + 1}` }));

    it('one panel from the org: the plate, "From {org}", "{n} up now", rows not boxes', () => {
        const { container } = render(<OrgNoticeGroup notices={many(2)} orgName="Jim's Rescue" prefs={UTC} now={NOW} />);
        const region = screen.getByRole('region', { name: "From Jim's Rescue" });
        expect(within(region).getByText('2 up now')).toBeInTheDocument();
        expect(container.querySelectorAll('[data-org-notices]')).toHaveLength(1);
        expect(region.querySelectorAll('[data-org-notice]')).toHaveLength(2);
        expect(within(region).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Notice 1', 'Notice 2']);
    });

    it('one past the limit shows every row: no button to reveal a single notice', () => {
        render(<OrgNoticeGroup notices={many(4)} orgName="Jim's Rescue" prefs={UTC} now={NOW} />);
        const region = screen.getByRole('region', { name: "From Jim's Rescue" });
        expect(region.querySelectorAll('[data-org-notice]')).toHaveLength(4);
        expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
    });

    it('rows rise in one after another; an Urgent row never moves', () => {
        const list = [notice({ id: 'a' }), notice({ id: 'u', type: AnnouncementType.Danger }), notice({ id: 'w', type: AnnouncementType.Warning })];
        const { container } = render(<OrgNoticeGroup notices={list} orgName="Jim's Rescue" prefs={UTC} now={NOW} />);
        const items = [...container.querySelectorAll('li')];
        expect(items.map((li) => li.classList.contains('sf-enter'))).toEqual([true, false, true]);
        expect(items.map((li) => li.style.getPropertyValue('--sf-stagger'))).toEqual(['0ms', '50ms', '100ms']);
        const urgent = items[1];
        const classes = [urgent, ...urgent.querySelectorAll('*')].map((el) => el.getAttribute('class') ?? '').join(' ');
        expect(classes).not.toMatch(/animate-|pulse|sf-wait|sf-enter/);
    });

    it('three shown, "Show {n} more" opens the rest in place and folds them back', () => {
        render(<OrgNoticeGroup notices={many(5)} orgName="Jim's Rescue" prefs={UTC} now={NOW} />);
        const region = screen.getByRole('region', { name: "From Jim's Rescue" });
        expect(region.querySelectorAll('[data-org-notice]')).toHaveLength(3);
        expect(within(region).getByText('5 up now')).toBeInTheDocument();
        const more = screen.getByRole('button', { name: 'Show 2 more' });
        expect(more).toHaveAttribute('aria-expanded', 'false');
        expect(more).toHaveAttribute('aria-controls', region.querySelector('ul')?.id);
        fireEvent.click(more);
        expect(region.querySelectorAll('[data-org-notice]')).toHaveLength(5);
        fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
        expect(region.querySelectorAll('[data-org-notice]')).toHaveLength(3);
    });

    it('nothing up draws nothing', () => {
        const { container } = render(<OrgNoticeGroup notices={[]} orgName="Jim's Rescue" now={NOW} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('signed by the org, no row in the group prints a member', () => {
        render(<OrgNoticeGroup notices={[notice({ author: 'Mira Sovik' }), notice({ id: 'n2', author: 'Tal Ren' })]} signedBy="org" orgName="Lodestar" now={NOW} />);
        const region = screen.getByRole('region', { name: 'From Lodestar' });
        expect(region.textContent).not.toMatch(/Mira Sovik|Tal Ren/);
        // The org's name once, in the header; each row says only when it was posted.
        expect(within(region).getAllByText('From Lodestar')).toHaveLength(1);
        expect([...region.querySelectorAll('[data-signed-line]')].map((s) => s.textContent)).toEqual(['Posted 3 Oct', 'Posted 3 Oct']);
    });
});

// The readers, by what they hold (the gate reads permissions, never the derived `role`).
const P = {
    Client: [] as string[],
    Member: ['request:accept', 'user:toggle_duty'],
    Dispatcher: ['request:dispatch', 'request:accept'],
    Admin: ['admin:access', 'request:dispatch', 'request:accept'],
};

describe('the audience rule (on permissions; Admins get the Members\' notices since 2026-10-06) and the homes\' filter', () => {
    it.each([
        [['Member'], 'Member', true],
        [['Member'], 'Dispatcher', true],
        // Whoever receives Admin notices also receives Member notices.
        [['Member'], 'Admin', true],
        [['Member'], 'Client', false],
        [['Client'], 'Client', true],
        [['Client'], 'Member', false],
        [['Client'], 'Admin', false],
        [['Admin'], 'Admin', true],
        [['Admin'], 'Dispatcher', false],
        [['Admin'], 'Member', false],
        [['Admin'], 'Client', false],
        [['Dispatcher'], 'Dispatcher', true],
        [['Dispatcher'], 'Admin', false],
        [['Login Screen'], 'Member', false],
        [['Login Screen'], 'Admin', false],
        [['Login Screen'], 'Client', false],
        [[], 'Admin', false],
    ] as const)('%j reaches a reader holding the %s permissions: %s', (audience, tier, reaches) => {
        expect(noticeReachesReader(audience, P[tier])).toBe(reaches);
        // The composer's head count reads the roster's tier word through the same table.
        expect(noticeReachesTier(audience, tier)).toBe(reaches);
    });

    it('an Admin is admin:access, not the word: a role named Admin without it is not an Admin reader', () => {
        expect(noticeAudiencesOf(['admin:access'])).toEqual(['Admin', 'Member']);
        expect(noticeAudiencesOf(['request:accept'])).toEqual(['Member']);
        expect(noticeReachesReader(['Admin'], ['request:accept'])).toBe(false);
    });

    it('a Client never sees a Member or Admin notice, and no member sees a Client-only one', () => {
        for (const audience of [['Member'], ['Admin'], ['Admin', 'Member'], ['Dispatcher']]) {
            expect(noticeReachesReader(audience, P.Client)).toBe(false);
        }
        for (const tier of ['Member', 'Dispatcher', 'Admin'] as const) {
            expect(noticeReachesReader(['Client'], P[tier])).toBe(false);
        }
    });

    it('the permission rule and the roster tier are one table (lib/db/mappers inferUserRoleTier)', async () => {
        const { inferUserRoleTier } = await import('../lib/db/mappers');
        const perms = ['admin:access', 'request:dispatch', 'request:triage', 'request:accept', 'user:toggle_duty', 'operations:view'];
        for (let mask = 0; mask < 1 << perms.length; mask++) {
            const held = perms.filter((_, i) => mask & (1 << i));
            expect(noticeAudiencesOf(held)).toEqual(noticeAudiencesOfTier(inferUserRoleTier(held)));
        }
    });

    it('no reader, no list: nothing reaches', () => {
        expect(noticeReachesReader(['Member'], undefined)).toBe(false);
        expect(noticeReachesReader(null, P.Member)).toBe(false);
        expect(noticeReachesTier(['Member'], undefined)).toBe(false);
    });

    it('noticesForReader keeps the order, drops the expired and the unaddressed', () => {
        const list: Announcement[] = [
            { id: 'a', title: 'A', body: '', author: 'x', type: AnnouncementType.Information, audience: ['Member'], publishDate: at(-DAY_MS) },
            { id: 'b', title: 'B', body: '', author: 'x', type: AnnouncementType.Information, audience: ['Member'], publishDate: at(-DAY_MS), expiryDate: at(-1) },
            { id: 'c', title: 'C', body: '', author: 'x', type: AnnouncementType.Information, audience: ['Admin'], publishDate: at(-DAY_MS) },
            { id: 'd', title: 'D', body: '', author: 'x', type: AnnouncementType.Information, audience: ['Member', 'Client'], publishDate: at(-DAY_MS), expiryDate: at(HOUR) },
        ];
        expect(noticesForReader(list, { permissions: P.Dispatcher }, NOW).map((a) => a.id)).toEqual(['a', 'd']);
        // An Admin's home shows the Members' notices as well as their own, in the order given.
        expect(noticesForReader(list, { permissions: P.Admin }, NOW).map((a) => a.id)).toEqual(['a', 'c', 'd']);
        expect(noticesForReader(list, { permissions: P.Client }, NOW).map((a) => a.id)).toEqual(['d']);
        expect(noticesForReader(list, undefined, NOW)).toEqual([]);
        expect(noticesForReader(list, { permissions: undefined }, NOW)).toEqual([]);
    });
});

describe('comes down: the stored expiry', () => {
    it('Never clears it, In 24 hours is the save time plus a day, On a date is the picked instant', () => {
        expect(expiryFor('never', '2026-10-10T18:00:00.000Z', NOW)).toBeNull();
        expect(expiryFor('day', null, NOW)).toBe(new Date(NOW + 24 * HOUR).toISOString());
        expect(expiryFor('date', '2026-10-10T18:00:00.000Z', NOW)).toBe('2026-10-10T18:00:00.000Z');
        expect(comesDownOf(undefined)).toBe('never');
        expect(comesDownOf('2026-10-10T18:00:00.000Z')).toBe('date');
    });
});

describe('the rules that must not come undone', () => {
    const root = path.resolve(__dirname, '..');
    const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

    it('the server strips a notice to the same caps the composer counts against (200 / 8,000)', () => {
        expect(NOTICE_TITLE_MAX).toBe(200);
        expect(NOTICE_BODY_MAX).toBe(8000);
        const src = read('lib/db/system.ts');
        const add = src.slice(src.indexOf('export async function addAnnouncement'), src.indexOf('export async function deleteAnnouncement'));
        expect(add.match(/stripHtmlSingleLine\(data\.title, NOTICE_TITLE_MAX\)/g)).toHaveLength(2);
        expect(add.match(/sharedStripHtml\(data\.body, NOTICE_BODY_MAX\)/g)).toHaveLength(2);
    });

    it('the legacy card is gone: nothing imports components/ui/Notice, and every place a notice shows uses the kit card', () => {
        expect(fs.existsSync(path.join(root, 'components/ui/Notice.tsx'))).toBe(false);
        for (const file of [
            'components/views/home/MemberHome.tsx',
            'components/views/client/ClientHomeView.tsx',
            'components/public/DoorShell.tsx',
            // The console's Notices page is retired; the Broadcasts desk is where notices are written and read back.
            'components/views/broadcasts/NoticesNow.tsx',
            'components/views/broadcasts/PastNotices.tsx',
        ]) {
            const src = read(file);
            expect(src, file).not.toMatch(/ui\/Notice['"]/);
            expect(src, file).toMatch(/\bOrgNotice(Group)?\b/);
        }
    });

    it('the door and the client home sign as the org', () => {
        expect(read('components/public/DoorShell.tsx')).toMatch(/<OrgNoticeGroup[\s\S]{0,200}signedBy="org"/);
        expect(read('components/views/client/ClientHomeView.tsx')).toMatch(/<OrgNoticeGroup[\s\S]{0,200}signedBy="org"/);
    });
});

describe('the picker reads the reader\'s zone, not the device\'s', () => {
    it('round-trips a wall clock in the profile zone, whatever zone the process runs in', () => {
        const ny = { timezone: 'America/New_York', dateFormat: 'iso_24h' };
        // 18:00 in New York in October (EDT, UTC-4) is 22:00 UTC.
        expect(fromZonedDatetimeValue('2026-10-10T18:00', ny)).toBe('2026-10-10T22:00:00.000Z');
        expect(toZonedDatetimeValue('2026-10-10T22:00:00.000Z', ny)).toBe('2026-10-10T18:00');
        // Across the change back to standard time (1 Nov 2026), the offset is the one on that day.
        expect(fromZonedDatetimeValue('2026-11-10T18:00', ny)).toBe('2026-11-10T23:00:00.000Z');
        expect(fromZonedDatetimeValue('2026-10-10T18:00', { timezone: 'Asia/Tokyo' })).toBe('2026-10-10T09:00:00.000Z');
        expect(fromZonedDatetimeValue('', ny)).toBeNull();
    });

    it('no profile zone (or one Intl does not know) falls back to the device, as before', () => {
        expect(fromZonedDatetimeValue('2026-10-10T18:00')).toBe(new Date('2026-10-10T18:00').toISOString());
        expect(fromZonedDatetimeValue('2026-10-10T18:00', { timezone: 'Not/AZone' })).toBe(new Date('2026-10-10T18:00').toISOString());
    });
});

describe('the server takes only a kind the card knows and a short list of role words', () => {
    it('keeps the four offered words and a stored role name, trimmed and without repeats', () => {
        expect(cleanNoticeKindAndAudience(AnnouncementType.Warning, ['Member', ' Dispatcher ', 'Member', 'Login Screen']))
            .toEqual({ type: AnnouncementType.Warning, audience: ['Member', 'Dispatcher', 'Login Screen'] });
    });

    it('an update that leaves a field out leaves it alone', () => {
        expect(cleanNoticeKindAndAudience(undefined, undefined)).toEqual({ type: undefined });
    });

    it.each([
        ['an unknown kind', 'Critical', ['Member']],
        ['no kind on a new notice', null, ['Member']],
        ['an audience that is not a list', AnnouncementType.Information, 'Member'],
        ['a word that is not text', AnnouncementType.Information, ['Member', 7]],
        ['an empty word', AnnouncementType.Information, ['  ']],
        ['an overlong word', AnnouncementType.Information, ['x'.repeat(65)]],
        ['too many words', AnnouncementType.Information, Array.from({ length: 17 }, (_, i) => `R${i}`)],
    ])('refuses %s', (_label, kind, audience) => {
        expect(() => cleanNoticeKindAndAudience(kind, audience)).toThrow();
    });

    it('both writes run the check before anything is stored', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '..', 'lib/db/system.ts'), 'utf8');
        const add = src.slice(src.indexOf('export async function addAnnouncement'), src.indexOf('export async function updateAnnouncement'));
        const update = src.slice(src.indexOf('export async function updateAnnouncement'), src.indexOf('export async function deleteAnnouncement'));
        for (const body of [add, update]) {
            expect(body.indexOf('cleanNoticeKindAndAudience(')).toBeGreaterThan(-1);
            expect(body.indexOf('cleanNoticeKindAndAudience(')).toBeLessThan(body.indexOf(".from('announcements')"));
            expect(body).toMatch(/type: checked\.type,\s+audience: checked\.audience,/);
        }
    });
});

describe('the Broadcasts desk\'s rows', () => {
    it('only the headline and body keep the reading measure: the head row and the tools span the row', () => {
        const { container } = render(<OrgNotice notice={notice({ type: AnnouncementType.Warning })} orgName="Jim's Rescue" prefs={UTC} now={NOW} tools={<button type="button">Edit</button>} />);
        const measured = [...container.querySelectorAll('.max-w-\\[80ch\\]')];
        expect(measured.map((el) => el.tagName)).toEqual(['H3', 'P']);
        expect(container.querySelector('[data-notice-tools]')?.closest('.max-w-\\[80ch\\]')).toBeNull();
    });

    it('bodyLines 2 clamps the body to two lines; a row with tools and no end says "No end", a reader\'s row does not', () => {
        render(<OrgNotice notice={notice({ expiryDate: undefined })} orgName="Jim's Rescue" prefs={UTC} now={NOW} bodyLines={2} tools={<span />} />);
        const body = document.querySelector('[data-notice-body]');
        expect(body).toHaveClass('line-clamp-2');
        expect(body).not.toHaveClass('line-clamp-3');
        expect(document.querySelector('[data-notice-until]')).toHaveTextContent('No end');
        cleanup();
        render(<OrgNotice notice={notice({ expiryDate: undefined })} orgName="Jim's Rescue" prefs={UTC} now={NOW} />);
        expect(document.querySelector('[data-notice-until]')).toBeNull();
    });

    it('a named group shows the bare count beside its title, never "{n} up now" twice', () => {
        render(<OrgNoticeGroup notices={[notice({ id: 'a' }), notice({ id: 'b' })]} orgName="Jim's Rescue" prefs={UTC} now={NOW} title="Notices up now" />);
        const region = screen.getByRole('region', { name: 'Notices up now' });
        expect(region.textContent).not.toContain('2 up now');
        expect(within(region).getByText('2')).toBeInTheDocument();
    });
});
