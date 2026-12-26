// lib/platformNotices.ts + lib/voices.ts — the platform notice's one vocabulary, held by behaviour.
//
// What each block proves:
//   1. The three kinds a member cannot put away, billing in the portal only, RESOLVED only from the live
//      incident, the slot's order.
//   2. the composer's parser refuses every bad shape against its field, never truncates, and derives what the kind
//      decides (the legacy type, the body, the component, billing's audience, maintenance's expiry);
//   3. who sees a notice: the audience and expiry rule equals lib/db/platform.ts announcementReachesSurface on a
//      sweep, the tenant rule drops kindless, billing, resolved and closed-window notices, each component reaches the
//      orgs that use it, and unknown facts SHOW the notice.
//   4. the browser's keys hide a notice only by the version it was dismissed or acknowledged at, never an incident;
//   5. the kicker's words in the reader's zone, on the EAM's 24-hour clock.

import { describe, it, expect } from 'vitest';
import {
    COMPONENT_SPEC, CATALOGUE_MODULES, INCIDENT_START_GRACE_MS, KIND_SPEC, LEGACY_NOTICE_TYPES, MAINTENANCE_WINDOW_MAX_MS,
    NOTICE_AUDIENCES, NOTICE_CONTENT_MAX, NOTICE_DRAFT_WORDS, NOTICE_NOT_LIVE, NOTICE_NOT_LIVE_WORDS, NOTICE_STORAGE_KEY,
    NOTICE_TITLE_MAX, PLATFORM_COMPONENTS, PLATFORM_NOTICE_ACTIONS, PLATFORM_NOTICE_KINDS, PLATFORM_NOTICES_STAMP_KEY,
    PLATFORM_NOTICES_SUBSET, POLICY_PATHS, RESOLVED_SHOWN_MS, SLOT_ORDER, STILL_WORKS_MAX,
    componentReachLine, componentReachesOrg, formatNoticeDay, formatNoticeDuration, noticeAckKey, noticeDeliversToPortal,
    noticeDeliversToTenant, noticeDismissKey, noticeHiddenBy, noticeMetaWords, noticeOrgFactsOf,
    parsePlatformNoticeDraft, parsePlatformNoticeEdit, parseResolveDraft, sortForSlot,
    type NoticeDeliveryRow, type NoticeDraftResult, type NoticeOrgFacts, type PlatformNoticeKind,
} from '../lib/platformNotices';
import { VOICE_SPEC, VOICES, voiceSpecOf } from '../lib/voices';
import { NOTIFICATION_VOICES } from '../lib/notificationSpine';
import { eamClock } from '../lib/eam';
import { RELEASE_KEY } from '../lib/version';
import type { PlatformNotice } from '../types';

const NOW = Date.parse('2026-10-04T12:00:00Z'); // a Sunday
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (ms: number): string => new Date(ms).toISOString();

const errorsOf = (r: NoticeDraftResult): Array<[string, string]> => (r.ok ? [] : r.errors.map((e) => [e.field, e.message]));
const rowOf = (r: NoticeDraftResult) => {
    if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.errors)}`);
    return r.row;
};

const DRAFT = {
    incident: { kind: 'incident', title: 'Voice channel occupancy is not updating', still_works: 'Voice works. Boards show Unavailable until this clears.', component: 'voice', audience: 'members' },
    degraded: { kind: 'degraded', title: 'Ship and commodity prices are 3 days old', still_works: 'Your own stock figures are fine.', component: 'catalogue', audience: 'all' },
    maintenance: { kind: 'maintenance', title: 'Database upgrade. About 40 minutes offline.', still_works: "Nothing you've filed is lost.", component: 'database', audience: 'members', starts_at: at(NOW + DAY), ends_at: at(NOW + DAY + 40 * MIN) },
    release: { kind: 'release', title: 'v16.0 is live.', still_works: 'What your org turns on is up to your officers.', audience: 'all' },
    policy: { kind: 'policy', title: "We're changing how long we keep voice session logs", still_works: 'Nothing about your records changes.', audience: 'members', starts_at: at(NOW + 10 * DAY), policy_path: '/privacy', content: '90 days becomes 30.\n\nThe diff is in the full terms.' },
    billing: { kind: 'billing', title: 'Your org is at 412 of 500 members', still_works: 'Nothing switches off, and clients stay unlimited.' },
} as const;

// ── 1. the specs ──────────────────────────────────────────────────────────────────────────────

describe('the specs are complete and say what says', () => {
    it('every kind and every component has a spec; the lists are 014\'s, in order', () => {
        expect(Object.keys(KIND_SPEC).sort()).toEqual([...PLATFORM_NOTICE_KINDS].sort());
        expect(Object.keys(COMPONENT_SPEC).sort()).toEqual([...PLATFORM_COMPONENTS].sort());
        expect([...PLATFORM_NOTICE_KINDS]).toEqual(['incident', 'maintenance', 'degraded', 'resolved', 'release', 'policy', 'billing']);
        expect([...PLATFORM_COMPONENTS]).toEqual(['discord', 'voice', 'push', 'catalogue', 'database', 'platform']);
        expect([...POLICY_PATHS]).toEqual(['/terms', '/privacy', '/disclaimers']);
        expect([...NOTICE_AUDIENCES]).toEqual(['portal', 'members', 'clients', 'all']);
        for (const k of PLATFORM_NOTICE_KINDS) {
            const s = KIND_SPEC[k];
            expect(s.word, k).toBe(k.toUpperCase());
            expect(s.icon, k).toMatch(/^fa-[a-z-]+$/);
            expect(LEGACY_NOTICE_TYPES, k).toContain(s.legacyType);
            for (const words of [s.rule, s.titleLabel, s.titleMissing, s.stillWorksLabel, s.stillWorksMissing]) {
                expect(words, k).toMatch(/^[A-Z]/);
                expect(words, `${k}: no em dash`).not.toMatch(/—/);
            }
        }
        for (const c of PLATFORM_COMPONENTS) {
            expect(COMPONENT_SPEC[c].label, c).toMatch(/^[A-Z]/);
            expect(COMPONENT_SPEC[c].capability, c).toMatch(/^[A-Z]/);
        }
    });

    it('Incident and degraded stay until resolved, policy waits for Acknowledge, the rest go in one tap', () => {
        const by = (d: string) => PLATFORM_NOTICE_KINDS.filter((k) => KIND_SPEC[k].dismiss === d);
        expect(by('until_resolved')).toEqual(['incident', 'degraded']);
        expect(by('acknowledge')).toEqual(['policy']);
        expect(by('one_tap')).toEqual(['maintenance', 'resolved', 'release', 'billing']);
    });

    it('the tape is red, amber and blue by severity on incident, degraded and maintenance only', () => {
        expect(Object.fromEntries(PLATFORM_NOTICE_KINDS.map((k) => [k, KIND_SPEC[k].tape]))).toEqual({
            incident: 'risk', maintenance: 'info', degraded: 'warn', resolved: null, release: null, policy: null, billing: null,
        });
        expect(KIND_SPEC.incident.tone).toBe('risk');
    });

    it('release and policy wear the platform violet, never the accent; no kind wears the accent', () => {
        expect(KIND_SPEC.release.tone).toBe('platform');
        expect(KIND_SPEC.policy.tone).toBe('platform');
        for (const k of PLATFORM_NOTICE_KINDS) expect(['risk', 'warn', 'info', 'ok', 'platform'], k).toContain(KIND_SPEC[k].tone);
    });

    it('billing goes to the portal only; RESOLVED is published only by RESOLVED', () => {
        expect(PLATFORM_NOTICE_KINDS.filter((k) => KIND_SPEC[k].surface === 'portal')).toEqual(['billing']);
        expect(KIND_SPEC.billing.audienceLocked).toBe('portal');
        expect(PLATFORM_NOTICE_KINDS.filter((k) => KIND_SPEC[k].publish === 'resolve')).toEqual(['resolved']);
    });

    it('the composer asks per kind: a component for what breaks, a window for maintenance, a date and terms for a policy', () => {
        const asks = (f: 'needsComponent' | 'needsStarted' | 'needsWindow' | 'needsEffective') => PLATFORM_NOTICE_KINDS.filter((k) => KIND_SPEC[k][f]);
        expect(asks('needsComponent')).toEqual(['incident', 'maintenance', 'degraded']);
        expect(asks('needsStarted')).toEqual(['incident', 'degraded']);
        expect(asks('needsWindow')).toEqual(['maintenance']);
        expect(asks('needsEffective')).toEqual(['policy']);
        expect(KIND_SPEC.incident.titleLabel).toBe('What broke');
        expect(KIND_SPEC.incident.stillWorksMissing).toBe('Add what still works.');
    });

    it('the slot holds every in-app kind once, in order; billing never', () => {
        expect([...SLOT_ORDER]).toEqual(['incident', 'degraded', 'policy', 'maintenance', 'resolved', 'release']);
        expect(new Set(SLOT_ORDER).size).toBe(SLOT_ORDER.length);
        expect(PLATFORM_NOTICE_KINDS.filter((k) => KIND_SPEC[k].surface === 'tenant').sort()).toEqual([...SLOT_ORDER].sort());
    });

    it('each component reaches the orgs that use it, and says so in the reach panel only when some orgs do not', () => {
        expect(Object.fromEntries(PLATFORM_COMPONENTS.map((c) => [c, COMPONENT_SPEC[c].reach]))).toEqual({
            discord: 'discord', voice: 'voice', push: 'all', catalogue: 'catalogue', database: 'all', platform: 'all',
        });
        for (const c of PLATFORM_COMPONENTS) expect(componentReachLine(c) === null, c).toBe(COMPONENT_SPEC[c].reach === 'all');
        expect(componentReachLine('discord')).toBe("Orgs that don't use Discord won't see it.");
        expect(COMPONENT_SPEC.voice.capability).toBe('Talking on voice');
        expect(COMPONENT_SPEC.push.capability).toBe('Alerts on your phone and desktop');
        expect(COMPONENT_SPEC.catalogue.capability).toBe('Ship and commodity prices');
        expect(COMPONENT_SPEC.database.capability).toBe('Saving anything');
        expect(COMPONENT_SPEC.platform.capability).toBe('MyRSI');
        expect(COMPONENT_SPEC.discord.capability).toBe('Discord alerts and Discord nets');
    });

    it('the three voices: a word and a label for each spine voice', () => {
        expect([...VOICES]).toEqual([...NOTIFICATION_VOICES]);
        expect(Object.keys(VOICE_SPEC).sort()).toEqual([...NOTIFICATION_VOICES].sort());
        expect({ org: VOICE_SPEC.org.word, platform: VOICE_SPEC.platform.word, build: VOICE_SPEC.build.word }).toEqual({ org: 'EAM', platform: 'MYRSI', build: 'RELEASE' });
        expect({ org: VOICE_SPEC.org.tone, platform: VOICE_SPEC.platform.tone, build: VOICE_SPEC.build.tone }).toEqual({ org: 'alert', platform: 'platform', build: 'accent' });
        expect(VOICE_SPEC.platform.srLabel).toBe('MyRSI notice');
        expect(voiceSpecOf('platform')).toBe(VOICE_SPEC.platform);
        for (const bad of [null, undefined, '', 'Platform', 'system', 7]) expect(voiceSpecOf(bad), String(bad)).toBeNull();
    });

    it('the wire names', () => {
        expect(PLATFORM_NOTICE_ACTIONS).toEqual({
            list: 'platform:get_announcements', create: 'platform:create_announcement', update: 'platform:update_announcement',
            resolve: 'platform:resolve_announcement', reach: 'platform:notice_reach', remove: 'platform:delete_announcement',
        });
        expect([PLATFORM_NOTICES_SUBSET, PLATFORM_NOTICES_STAMP_KEY, NOTICE_NOT_LIVE]).toEqual(['platform_notices', 'platform_notices_stamp', 'notice_not_live']);
        expect(NOTICE_NOT_LIVE_WORDS).toBe("That notice isn't live, or it's already resolved.");
        expect(RESOLVED_SHOWN_MS).toBe(DAY);
    });
});

// ── 2. the composer's parser ─────────────────────────────────────────────────────────────────

describe('parsePlatformNoticeDraft — every kind publishes in its shape', () => {
    it('incident: the component, the derived alert type, its line as the body, started now, no expiry', () => {
        const r = rowOf(parsePlatformNoticeDraft(DRAFT.incident, NOW));
        expect(r).toEqual({
            kind: 'incident', title: DRAFT.incident.title, content: DRAFT.incident.still_works, type: 'alert', audience: 'members',
            component: 'voice', still_works: DRAFT.incident.still_works, starts_at: at(NOW), ends_at: null, policy_path: null, expires_at: null,
        });
    });

    it('an incident that started earlier keeps its start; one up to five minutes ahead (a browser clock) is taken as given', () => {
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.incident, starts_at: at(NOW - 3 * HOUR) }, NOW)).starts_at).toBe(at(NOW - 3 * HOUR));
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.incident, starts_at: at(NOW + INCIDENT_START_GRACE_MS) }, NOW)).starts_at).toBe(at(NOW + INCIDENT_START_GRACE_MS));
        expect(errorsOf(parsePlatformNoticeDraft({ ...DRAFT.incident, starts_at: at(NOW + INCIDENT_START_GRACE_MS + 1000) }, NOW))).toEqual([['starts_at', "It can't have started in the future."]]);
    });

    it('an incident or a degradation never expires, whatever is sent (it ends by RESOLVED or a take-down)', () => {
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.incident, expires_at: at(NOW + DAY) }, NOW)).expires_at).toBeNull();
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.degraded, expires_at: at(NOW + DAY) }, NOW)).expires_at).toBeNull();
        expect(rowOf(parsePlatformNoticeDraft(DRAFT.degraded, NOW)).type).toBe('warning');
    });

    it('maintenance: the window, its end as the expiry, the warning type', () => {
        const r = rowOf(parsePlatformNoticeDraft(DRAFT.maintenance, NOW));
        expect([r.starts_at, r.ends_at, r.expires_at, r.type, r.component]).toEqual([at(NOW + DAY), at(NOW + DAY + 40 * MIN), at(NOW + DAY + 40 * MIN), 'warning', 'database']);
        // an open window can be announced: it started an hour ago and closes in an hour
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.maintenance, starts_at: at(NOW - HOUR), ends_at: at(NOW + HOUR) }, NOW)).ends_at).toBe(at(NOW + HOUR));
        // a week exactly is a window; a week and a minute is not
        expect(parsePlatformNoticeDraft({ ...DRAFT.maintenance, starts_at: at(NOW), ends_at: at(NOW + MAINTENANCE_WINDOW_MAX_MS) }, NOW).ok).toBe(true);
    });

    it('release: the whole platform, info, an optional future expiry', () => {
        const r = rowOf(parsePlatformNoticeDraft({ ...DRAFT.release, component: 'discord' }, NOW));
        expect([r.component, r.type, r.audience, r.expires_at, r.starts_at]).toEqual(['platform', 'info', 'all', null, null]);
        expect(rowOf(parsePlatformNoticeDraft({ ...DRAFT.release, expires_at: at(NOW + 7 * DAY) }, NOW)).expires_at).toBe(at(NOW + 7 * DAY));
    });

    it('policy: its paragraphs as the body (tidied, one blank line apart), the date, the terms, the whole platform', () => {
        const r = rowOf(parsePlatformNoticeDraft({ ...DRAFT.policy, content: '  90 days\nbecomes 30.  \r\n\r\n\r\n The diff is   in the full terms. ' }, NOW));
        expect([r.content, r.starts_at, r.policy_path, r.component, r.type]).toEqual(['90 days becomes 30.\n\nThe diff is in the full terms.', at(NOW + 10 * DAY), '/privacy', 'platform', 'info']);
    });

    it('billing: the portal and no component, whatever is sent', () => {
        const r = rowOf(parsePlatformNoticeDraft({ ...DRAFT.billing, audience: 'members', component: 'push' }, NOW));
        expect([r.audience, r.component, r.type]).toEqual(['portal', null, 'info']);
    });

    it('no audience sent: members; a kind\'s words are tidied (whitespace runs collapsed, ends trimmed)', () => {
        const r = rowOf(parsePlatformNoticeDraft({ ...DRAFT.incident, audience: undefined, title: '  Voice\n\nboards   are  stale ', still_works: '\tVoice works.\n' }, NOW));
        expect([r.audience, r.title, r.still_works]).toEqual(['members', 'Voice boards are stale', 'Voice works.']);
    });

    it('140 and 400 characters are the bounds, counted as characters (an astral character is one)', () => {
        const rocket = '\u{1F680}';
        expect(parsePlatformNoticeDraft({ ...DRAFT.incident, title: rocket.repeat(NOTICE_TITLE_MAX), still_works: rocket.repeat(STILL_WORKS_MAX) }, NOW).ok).toBe(true);
        expect(errorsOf(parsePlatformNoticeDraft({ ...DRAFT.incident, title: 'x'.repeat(NOTICE_TITLE_MAX + 1) }, NOW))).toEqual([['title', 'Keep it to 140 characters.']]);
        expect(errorsOf(parsePlatformNoticeDraft({ ...DRAFT.incident, still_works: 'y'.repeat(STILL_WORKS_MAX + 1) }, NOW))).toEqual([['still_works', 'Keep it to 400 characters.']]);
    });
});

describe('parsePlatformNoticeDraft — refuses, each against its field, never truncating', () => {
    const CASES: ReadonlyArray<readonly [string, unknown, Array<[string, string]>]> = [
        ['no kind', { ...DRAFT.release, kind: undefined }, [['kind', 'Pick what kind of notice this is.']]],
        ['a kind outside the seven', { ...DRAFT.release, kind: 'outage' }, [['kind', 'Pick what kind of notice this is.']]],
        ['a kind in the wrong case', { ...DRAFT.release, kind: 'Incident' }, [['kind', 'Pick what kind of notice this is.']]],
        ['RESOLVED from the composer', { ...DRAFT.release, kind: 'resolved' }, [['kind', 'Publish Resolved from the live incident.']]],
        ['not an object', 'incident', [['kind', 'Pick what kind of notice this is.']]],
        ['an incident with no title', { ...DRAFT.incident, title: '   ' }, [['title', 'Add what broke.']]],
        ['a release with no title', { ...DRAFT.release, title: '' }, [['title', 'Add a headline.']]],
        ['a policy with no title', { ...DRAFT.policy, title: undefined }, [['title', "Add what's changing."]]],
        ['what still works left out (every kind)', { ...DRAFT.release, still_works: '' }, [['still_works', 'Add what still works.']]],
        ['what still works as spaces', { ...DRAFT.incident, still_works: ' \n\t ' }, [['still_works', 'Add what still works.']]],
        ['a hidden character in the title', { ...DRAFT.incident, title: 'Voice\u0007 boards' }, [['title', 'It has a hidden character. Type it again.']]],
        ['a C1 control in the line', { ...DRAFT.incident, still_works: 'Voice\u0085works' }, [['still_works', 'It has a hidden character. Type it again.']]],
        ['a lone surrogate in the title', { ...DRAFT.incident, title: 'Voice \uD83D boards' }, [['title', 'It has a hidden character. Type it again.']]],
        ['an incident about no part of MyRSI', { ...DRAFT.incident, component: undefined }, [['component', 'Pick what it affects.']]],
        ['an incident about a part MyRSI does not have', { ...DRAFT.incident, component: 'gateway' }, [['component', 'Pick what it affects.']]],
        ['a degradation about no part', { ...DRAFT.degraded, component: null }, [['component', 'Pick what it affects.']]],
        ['maintenance about no part', { ...DRAFT.maintenance, component: '' }, [['component', 'Pick what it affects.']]],
        ['an audience outside members, clients and all', { ...DRAFT.incident, audience: 'everyone' }, [['audience', 'Pick who sees it.']]],
        ['the portal for an in-app kind', { ...DRAFT.incident, audience: 'portal' }, [['audience', 'Pick who sees it.']]],
        ['an incident start that does not parse', { ...DRAFT.incident, starts_at: 'yesterday' }, [['starts_at', 'Pick a real date and time.']]],
        ['a maintenance window with no end', { ...DRAFT.maintenance, ends_at: undefined }, [['window', 'Set when the window opens and closes.']]],
        ['a maintenance window with no start', { ...DRAFT.maintenance, starts_at: null }, [['window', 'Set when the window opens and closes.']]],
        ['a window that closes as it opens', { ...DRAFT.maintenance, starts_at: at(NOW + DAY), ends_at: at(NOW + DAY) }, [['window', 'The window has to close after it opens.']]],
        ['a window that closes before it opens', { ...DRAFT.maintenance, starts_at: at(NOW + DAY), ends_at: at(NOW + DAY - MIN) }, [['window', 'The window has to close after it opens.']]],
        ['a window that has closed', { ...DRAFT.maintenance, starts_at: at(NOW - 2 * HOUR), ends_at: at(NOW - HOUR) }, [['window', 'That window has already closed.']]],
        ['a window of a week and a minute', { ...DRAFT.maintenance, starts_at: at(NOW), ends_at: at(NOW + MAINTENANCE_WINDOW_MAX_MS + MIN) }, [['window', 'Keep the window under 7 days.']]],
        ['a window that does not parse', { ...DRAFT.maintenance, ends_at: 'Sunday' }, [['window', 'Pick a real date and time.']]],
        ['a policy with no date it takes effect', { ...DRAFT.policy, starts_at: undefined }, [['starts_at', 'Set the date it takes effect.']]],
        ['a policy with no terms', { ...DRAFT.policy, policy_path: undefined }, [['policy_path', 'Pick the full terms.']]],
        ['a policy whose terms are not one of the three pages', { ...DRAFT.policy, policy_path: 'https://example.com/terms' }, [['policy_path', 'Pick the full terms.']]],
        ['a policy that says nothing changes', { ...DRAFT.policy, content: '\n\n  \n' }, [['content', 'Say what changes.']]],
        ['a policy in four paragraphs', { ...DRAFT.policy, content: 'One.\n\nTwo.\n\nThree.\n\nFour.' }, [['content', 'Keep it to three short paragraphs.']]],
        ['a policy over the body\'s bound', { ...DRAFT.policy, content: `${'x'.repeat(NOTICE_CONTENT_MAX)}\n\ny` }, [['content', 'Keep it to 4000 characters.']]],
        ['a release that expires in the past', { ...DRAFT.release, expires_at: at(NOW - MIN) }, [['expires_at', 'Pick a time in the future.']]],
        ['a release that expires now', { ...DRAFT.release, expires_at: at(NOW) }, [['expires_at', 'Pick a time in the future.']]],
        ['a release expiry that does not parse', { ...DRAFT.release, expires_at: 'never' }, [['expires_at', 'Pick a real date and time.']]],
    ];
    for (const [what, draft, want] of CASES) {
        it(`refuses ${what}`, () => {
            expect(errorsOf(parsePlatformNoticeDraft(draft, NOW))).toEqual(want);
        });
    }

    it('every refusal at once, each against its field, in field order', () => {
        const r = parsePlatformNoticeDraft({ kind: 'maintenance', title: '', still_works: '', audience: 'nobody' }, NOW);
        expect(errorsOf(r)).toEqual([
            ['title', "Add what's happening."], ['still_works', 'Add what still works.'], ['audience', 'Pick who sees it.'],
            ['component', 'Pick what it affects.'], ['window', 'Set when the window opens and closes.'],
        ]);
    });

    it('the words are the registry\'s', () => {
        expect(NOTICE_DRAFT_WORDS.tooLong(140)).toBe('Keep it to 140 characters.');
        expect(NOTICE_DRAFT_WORDS.windowLong).toBe('Keep the window under 7 days.');
    });
});

describe('parsePlatformNoticeEdit — the row\'s kind, the same rules', () => {
    it('a blank start stays blank on an edit (the RESOLVED function falls back to created_at)', () => {
        expect(rowOf(parsePlatformNoticeEdit('incident', { ...DRAFT.incident, starts_at: null }, NOW)).starts_at).toBeNull();
        expect(rowOf(parsePlatformNoticeEdit('incident', { ...DRAFT.incident, starts_at: at(NOW - DAY) }, NOW)).starts_at).toBe(at(NOW - DAY));
    });

    it('the kind is the row\'s, whatever the edit says', () => {
        expect(rowOf(parsePlatformNoticeEdit('release', { ...DRAFT.release, kind: 'incident' }, NOW)).kind).toBe('release');
    });

    it('a RESOLVED notice: its words may change, its dates come from the row and are required', () => {
        const row = { kind: 'resolved', title: 'Voice boards are back', still_works: 'Discord stopped answering us.', component: 'voice', audience: 'members',
            starts_at: at(NOW - 3 * HOUR), ends_at: at(NOW - HOUR), expires_at: at(NOW - HOUR + DAY) };
        const r = rowOf(parsePlatformNoticeEdit('resolved', { ...row, title: 'Voice boards are working again' }, NOW));
        expect([r.title, r.starts_at, r.ends_at, r.expires_at, r.content, r.component]).toEqual(['Voice boards are working again', row.starts_at, row.ends_at, row.expires_at, row.still_works, 'voice']);
        expect(errorsOf(parsePlatformNoticeEdit('resolved', { ...row, expires_at: null }, NOW))).toEqual([['starts_at', 'This resolved notice is missing its dates.']]);
        expect(errorsOf(parsePlatformNoticeEdit('resolved', { ...row, still_works: '' }, NOW))).toEqual([['still_works', 'Add what happened.']]);
    });

    it('an edit of a maintenance window that has closed is refused like a new one', () => {
        expect(errorsOf(parsePlatformNoticeEdit('maintenance', { ...DRAFT.maintenance, starts_at: at(NOW - 2 * HOUR), ends_at: at(NOW - HOUR) }, NOW)))
            .toEqual([['window', 'That window has already closed.']]);
    });
});

describe('parseResolveDraft — "Publish resolved": what is working again, and what happened', () => {
    it('admits the two lines, tidied', () => {
        expect(parseResolveDraft({ id: 'x', title: '  Voice boards\nare back ', still_works: 'Discord stopped answering us.\n\nBoards said Unavailable.' }))
            .toEqual({ ok: true, title: 'Voice boards are back', still_works: 'Discord stopped answering us. Boards said Unavailable.' });
        const rocket = '\u{1F680}';
        expect(parseResolveDraft({ title: rocket.repeat(NOTICE_TITLE_MAX), still_works: rocket.repeat(STILL_WORKS_MAX) }).ok).toBe(true);
    });

    it('refuses each line against its field, in the resolve modal\'s words; every refusal at once', () => {
        const errs = (raw: unknown) => { const r = parseResolveDraft(raw); return r.ok ? [] : r.errors.map((e) => [e.field, e.message]); };
        expect(errs({ title: '', still_works: '' })).toEqual([['title', "Add what's working again."], ['still_works', 'Add what happened.']]);
        expect(errs({ title: 'x'.repeat(NOTICE_TITLE_MAX + 1), still_works: 'ok' })).toEqual([['title', 'Keep it to 140 characters.']]);
        expect(errs({ title: 'ok', still_works: 'y'.repeat(STILL_WORKS_MAX + 1) })).toEqual([['still_works', 'Keep it to 400 characters.']]);
        expect(errs({ title: 'Back\u0000', still_works: 'ok' })).toEqual([['title', 'It has a hidden character. Type it again.']]);
        expect(errs(null)).toEqual([['title', "Add what's working again."], ['still_works', 'Add what happened.']]);
    });
});

// ── 3. who sees a notice ─────────────────────────────────────────────────────────────────────

const LIVE = (over: Partial<NoticeDeliveryRow> = {}): NoticeDeliveryRow => ({ is_active: true, audience: 'members', expires_at: null, kind: 'incident', component: 'push', resolved_at: null, ends_at: null, ...over });
const KNOWN: NoticeOrgFacts = { discordBound: true, voiceConfigured: true, catalogueUser: true };

describe('noticeDeliversToTenant — the slot\'s rule', () => {
    it('a live incident for members reaches members, and not clients', () => {
        expect(noticeDeliversToTenant(LIVE(), 'members', KNOWN, NOW)).toBe(true);
        expect(noticeDeliversToTenant(LIVE(), 'clients', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ audience: 'all' }), 'clients', KNOWN, NOW)).toBe(true);
    });

    it('a notice from (no kind) reaches no member (reading ); an unknown kind neither', () => {
        expect(noticeDeliversToTenant(LIVE({ kind: null }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: undefined }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'outage' }), 'members', KNOWN, NOW)).toBe(false);
    });

    it('billing never enters the app, whatever its audience', () => {
        expect(noticeDeliversToTenant(LIVE({ kind: 'billing', audience: 'all', component: null }), 'members', KNOWN, NOW)).toBe(false);
    });

    it('a resolved incident or degradation is gone at once; its RESOLVED shows', () => {
        expect(noticeDeliversToTenant(LIVE({ resolved_at: at(NOW - MIN) }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'degraded', resolved_at: 'any value at all' }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'resolved', expires_at: at(NOW + HOUR) }), 'members', KNOWN, NOW)).toBe(true);
        expect(noticeDeliversToTenant(LIVE({ kind: 'resolved', expires_at: at(NOW - 1) }), 'members', KNOWN, NOW)).toBe(false);
    });

    it('maintenance shows until its window closes; a window that cannot be read is closed', () => {
        expect(noticeDeliversToTenant(LIVE({ kind: 'maintenance', ends_at: at(NOW + 1) }), 'members', KNOWN, NOW)).toBe(true);
        expect(noticeDeliversToTenant(LIVE({ kind: 'maintenance', ends_at: at(NOW) }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'maintenance', ends_at: null }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'maintenance', ends_at: 'Sunday' }), 'members', KNOWN, NOW)).toBe(false);
        // the window only matters to maintenance
        expect(noticeDeliversToTenant(LIVE({ kind: 'incident', ends_at: at(NOW - DAY) }), 'members', KNOWN, NOW)).toBe(true);
    });

    it('the audience and expiry rule holds underneath: a draft, a portal notice, an expired one', () => {
        expect(noticeDeliversToTenant(LIVE({ is_active: false }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ audience: 'portal' }), 'members', KNOWN, NOW)).toBe(false);
        expect(noticeDeliversToTenant(LIVE({ kind: 'release', expires_at: at(NOW - 1) }), 'members', KNOWN, NOW)).toBe(false);
    });

    it('each component reaches the orgs that use it; one every org uses reaches an org that uses nothing', () => {
        const NONE: NoticeOrgFacts = { discordBound: false, voiceConfigured: false, catalogueUser: false };
        const reach = (component: string, facts: NoticeOrgFacts | null) => noticeDeliversToTenant(LIVE({ component }), 'members', facts, NOW);
        expect(Object.fromEntries(PLATFORM_COMPONENTS.map((c) => [c, reach(c, NONE)]))).toEqual({
            discord: false, voice: false, push: true, catalogue: false, database: true, platform: true,
        });
        expect(Object.fromEntries(PLATFORM_COMPONENTS.map((c) => [c, reach(c, KNOWN)]))).toEqual({
            discord: true, voice: true, push: true, catalogue: true, database: true, platform: true,
        });
        expect([reach('discord', { ...NONE, discordBound: true }), reach('voice', { ...NONE, voiceConfigured: true }), reach('catalogue', { ...NONE, catalogueUser: true })])
            .toEqual([true, true, true]);
        // one fact does not answer for another
        expect(reach('discord', { discordBound: false, voiceConfigured: true, catalogueUser: true })).toBe(false);
    });

    it('facts that could not be read SHOW the notice', () => {
        const UNKNOWN: NoticeOrgFacts = { discordBound: null, voiceConfigured: null, catalogueUser: null };
        for (const c of PLATFORM_COMPONENTS) {
            expect(noticeDeliversToTenant(LIVE({ component: c }), 'members', UNKNOWN, NOW), c).toBe(true);
            expect(noticeDeliversToTenant(LIVE({ component: c }), 'members', null, NOW), c).toBe(true);
        }
        expect(componentReachesOrg(null, { discordBound: false, voiceConfigured: false, catalogueUser: false })).toBe(true);
        expect(componentReachesOrg('gateway', { discordBound: false, voiceConfigured: false, catalogueUser: false })).toBe(true);
    });
});

describe('noticeDeliversToPortal — the portal keeps old notices and its billing, and retires what the slot retires', () => {
    const P = (over: Partial<NoticeDeliveryRow>): NoticeDeliveryRow => ({ is_active: true, audience: 'portal', expires_at: null, kind: null, component: null, resolved_at: null, ends_at: null, ...over });
    it('reads', () => {
        expect(noticeDeliversToPortal(P({}), NOW)).toBe(true);
        expect(noticeDeliversToPortal(P({ kind: 'billing' }), NOW)).toBe(true);
        expect(noticeDeliversToPortal(P({ kind: 'incident', audience: 'all' }), NOW)).toBe(true);
        expect(noticeDeliversToPortal(P({ kind: 'incident', audience: 'all', resolved_at: at(NOW) }), NOW)).toBe(false);
        expect(noticeDeliversToPortal(P({ kind: 'maintenance', audience: 'all', ends_at: at(NOW - 1) }), NOW)).toBe(false);
        expect(noticeDeliversToPortal(P({ kind: 'maintenance', audience: 'all', ends_at: at(NOW + 1) }), NOW)).toBe(true);
        expect(noticeDeliversToPortal(P({ kind: 'incident', audience: 'members' }), NOW)).toBe(false);
        expect(noticeDeliversToPortal(P({ kind: 'outage' }), NOW)).toBe(false);
        expect(noticeDeliversToPortal(P({ is_active: false }), NOW)).toBe(false);
    });
});

describe('noticeOrgFactsOf — three settings paths and the module switches', () => {
    it('a bound guild, a LiveKit URL and the default modules', () => {
        expect(noticeOrgFactsOf({ guildId: '123456789012345678', radioUrl: 'wss://lk.example', starCommsBaseUrl: null }, {}))
            .toEqual({ discordBound: true, voiceConfigured: true, catalogueUser: true }); // Fleet is on by default
    });

    it('nothing set: false, false, and the catalogue by the modules', () => {
        const allOff = Object.fromEntries(CATALOGUE_MODULES.map((k) => [k, { enabled: false }]));
        expect(noticeOrgFactsOf({ guildId: '', radioUrl: '  ', starCommsBaseUrl: undefined }, allOff)).toEqual({ discordBound: false, voiceConfigured: false, catalogueUser: false });
        for (const k of CATALOGUE_MODULES) {
            expect(noticeOrgFactsOf({}, { ...allOff, [k]: { enabled: true } }).catalogueUser, k).toBe(true);
        }
    });

    it('a Star Comms shard is voice only with its module on', () => {
        const shard = { starCommsBaseUrl: 'https://shard.example' };
        expect(noticeOrgFactsOf(shard, { starcomms: { enabled: true } }).voiceConfigured).toBe(true);
        expect(noticeOrgFactsOf(shard, { starcomms: { enabled: false } }).voiceConfigured).toBe(false);
        expect(noticeOrgFactsOf(shard, {}).voiceConfigured).toBe(false); // off by default
        expect(noticeOrgFactsOf(shard, null).voiceConfigured).toBeNull(); // the switch could not be read
    });

    it('a failed read is unknown, never false', () => {
        expect(noticeOrgFactsOf(null, {})).toEqual({ discordBound: null, voiceConfigured: null, catalogueUser: true });
        expect(noticeOrgFactsOf({ radioUrl: 'wss://lk.example' }, null)).toEqual({ discordBound: false, voiceConfigured: true, catalogueUser: null });
    });
});

// ── 4. the slot's order and the browser's memory ─────────────────────────────────────────────

const N = (id: string, kind: PlatformNoticeKind, updatedAt: string | null, createdAt: string | null = null): PlatformNotice => ({
    id, kind, updatedAt, createdAt, title: id, content: '', type: null, audience: 'members', expiresAt: null, component: null, stillWorks: 'x',
    startsAt: null, endsAt: null, policyPath: null,
});

describe('sortForSlot', () => {
    it('SLOT_ORDER first, newest first inside a kind, billing dropped, the input untouched', () => {
        const input = [
            N('release', 'release', at(NOW)), N('m-old', 'maintenance', at(NOW - DAY)), N('billing', 'billing', at(NOW)), N('m-new', 'maintenance', at(NOW)),
            N('policy', 'policy', at(NOW)), N('resolved', 'resolved', at(NOW)), N('deg', 'degraded', at(NOW)), N('inc-old', 'incident', null, at(NOW - DAY)),
            N('inc-new', 'incident', at(NOW)),
        ];
        const copy = [...input];
        expect(sortForSlot(input).map((n) => n.id)).toEqual(['inc-new', 'inc-old', 'deg', 'policy', 'm-new', 'm-old', 'resolved', 'release']);
        expect(input).toEqual(copy);
    });

    it('two of a kind with no readable time keep their order', () => {
        expect(sortForSlot([N('a', 'release', null), N('b', 'release', 'x'), N('c', 'release', null)]).map((n) => n.id)).toEqual(['a', 'b', 'c']);
    });
});

describe('the browser\'s keys', () => {
    it('a key per version', () => {
        // Its own key, no other code's.
        expect(NOTICE_STORAGE_KEY).toBe('myrsi.platformNotices.seen.v1');
        expect(noticeDismissKey({ id: 'n1', updatedAt: '2026-10-04T10:00:00Z' })).toBe('n1:2026-10-04T10:00:00Z');
        expect(noticeAckKey({ id: 'n1', updatedAt: '2026-10-04T10:00:00Z' })).toBe('ack:n1:2026-10-04T10:00:00Z');
        expect(noticeDismissKey({ id: 'n1', updatedAt: null })).toBe('n1:');
    });

    it('an incident and a degradation are never hidden, whatever this browser stored', () => {
        for (const kind of ['incident', 'degraded'] as const) {
            const n = N('n1', kind, 'v1');
            expect(noticeHiddenBy(n, new Set([noticeDismissKey(n), noticeAckKey(n)])), kind).toBe(false);
        }
    });

    it('a policy is hidden only by its acknowledgement of this version, never by a dismissal', () => {
        const p = N('p1', 'policy', 'v1');
        expect(noticeHiddenBy(p, new Set([noticeDismissKey(p)]))).toBe(false);
        expect(noticeHiddenBy(p, new Set([noticeAckKey(p)]))).toBe(true);
        expect(noticeHiddenBy(N('p1', 'policy', 'v2'), new Set([noticeAckKey(p)])), 'edited: it asks again').toBe(false);
    });

    it('the rest are hidden by a dismissal of this version; an edited one shows again', () => {
        for (const kind of ['maintenance', 'resolved', 'release', 'billing'] as const) {
            const n = N('n1', kind, 'v1');
            expect(noticeHiddenBy(n, new Set()), kind).toBe(false);
            expect(noticeHiddenBy(n, new Set([noticeDismissKey(n)])), kind).toBe(true);
            expect(noticeHiddenBy(n, new Set([noticeAckKey(n)])), `${kind}: an acknowledgement is not a dismissal`).toBe(false);
            expect(noticeHiddenBy(N('n1', kind, 'v2'), new Set([noticeDismissKey(n)])), `${kind}: edited`).toBe(false);
        }
    });
});

// ── 5. the kicker's words ────────────────────────────────────────────────────────────────────

const meta = (kind: PlatformNoticeKind, startsAt: string | null, endsAt: string | null, timezone: string, createdAt: string | null = null) =>
    noticeMetaWords({ kind, startsAt, endsAt, createdAt }, NOW, { timezone });

describe('noticeMetaWords — in the reader\'s zone, on the 24-hour clock', () => {
    it('incident: LIVE SINCE the time; the day when it is not today; the date (and year) further back', () => {
        expect(meta('incident', '2026-10-04T10:40:00Z', null, 'UTC')).toBe('LIVE SINCE 10:40');
        expect(meta('incident', '2026-10-04T10:40:00Z', null, 'Asia/Tokyo')).toBe('LIVE SINCE 19:40');
        expect(meta('incident', '2026-10-04T10:40:00Z', null, 'America/New_York')).toBe('LIVE SINCE 06:40');
        expect(meta('incident', '2026-10-03T10:40:00Z', null, 'UTC')).toBe('LIVE SINCE SAT 10:40');
        expect(meta('incident', '2026-09-28T10:40:00Z', null, 'UTC')).toBe('LIVE SINCE MON 10:40');
        expect(meta('incident', '2026-09-27T10:40:00Z', null, 'UTC')).toBe('LIVE SINCE 27 SEP 10:40');
        expect(meta('incident', '2025-12-30T10:40:00Z', null, 'UTC')).toBe('LIVE SINCE 30 DEC 2025 10:40');
        // no start: the time it was published; neither: LIVE alone, never a made-up time
        expect(meta('incident', null, null, 'UTC', '2026-10-04T09:05:00Z')).toBe('LIVE SINCE 09:05');
        expect(meta('incident', null, null, 'UTC')).toBe('LIVE');
    });

    it('the clock is the EAM\'s: the same HH:MM for every zone and every minute of a day', () => {
        for (const tz of ['UTC', 'Asia/Tokyo', 'America/New_York', 'Australia/Sydney', 'Europe/London']) {
            const today = Date.parse('2026-10-04T00:00:00Z');
            for (let m = 0; m < 24 * 60; m += 37) {
                const t = today + m * MIN;
                const words = meta('incident', at(t), null, tz);
                expect(words.endsWith(eamClock(at(t), tz)), `${tz} ${at(t)} → ${words}`).toBe(true);
            }
        }
    });

    it('maintenance: the window by its day, YOUR TIME; the end\'s day too across midnight; the date beyond a week', () => {
        expect(meta('maintenance', '2026-10-04T18:00:00Z', '2026-10-04T18:40:00Z', 'UTC')).toBe('SUN 18:00–18:40 YOUR TIME');
        expect(meta('maintenance', '2026-10-04T18:00:00Z', '2026-10-04T18:40:00Z', 'Asia/Tokyo')).toBe('MON 03:00–03:40 YOUR TIME');
        expect(meta('maintenance', '2026-10-05T23:00:00Z', '2026-10-06T01:00:00Z', 'UTC')).toBe('MON 23:00–TUE 01:00 YOUR TIME');
        expect(meta('maintenance', '2026-10-05T23:00:00Z', '2026-10-06T01:00:00Z', 'Asia/Tokyo')).toBe('TUE 08:00–10:00 YOUR TIME');
        expect(meta('maintenance', '2026-10-14T03:00:00Z', '2026-10-14T03:40:00Z', 'UTC')).toBe('14 OCT 03:00–03:40 YOUR TIME');
        expect(meta('maintenance', null, '2026-10-14T03:40:00Z', 'UTC')).toBe('');
    });

    it('resolved: how long it lasted', () => {
        expect(meta('resolved', '2026-10-04T08:00:00Z', '2026-10-04T10:14:00Z', 'UTC')).toBe('LASTED 2H 14M');
        expect(meta('resolved', '2026-10-04T08:00:00Z', '2026-10-04T08:00:30Z', 'UTC')).toBe('LASTED UNDER A MINUTE');
        expect(meta('resolved', '2026-10-04T08:05:00Z', '2026-10-04T08:00:00Z', 'UTC'), 'a skewed clock').toBe('LASTED UNDER A MINUTE');
        expect(meta('resolved', '2026-10-02T08:00:00Z', '2026-10-03T11:00:00Z', 'UTC')).toBe('LASTED 1D 3H');
        expect(meta('resolved', null, '2026-10-03T11:00:00Z', 'UTC')).toBe('');
    });

    it('release: this build\'s line; policy: the day it takes effect, in the reader\'s zone', () => {
        expect(meta('release', null, null, 'UTC')).toBe(`V${RELEASE_KEY}`);
        expect(`V${RELEASE_KEY}`).toMatch(/^V\d+\.\d+$/);
        expect(meta('policy', '2026-10-14T00:00:00Z', null, 'UTC')).toBe('TAKES EFFECT 14 OCT');
        expect(meta('policy', '2026-10-14T00:00:00Z', null, 'America/New_York')).toBe('TAKES EFFECT 13 OCT');
        expect(meta('policy', '2027-01-14T00:00:00Z', null, 'UTC')).toBe('TAKES EFFECT 14 JAN 2027');
        expect(meta('policy', 'soon', null, 'UTC')).toBe('');
    });

    it('degraded and billing say nothing after the kind', () => {
        expect(meta('degraded', '2026-10-04T10:40:00Z', null, 'UTC')).toBe('');
        expect(meta('billing', '2026-10-04T10:40:00Z', null, 'UTC')).toBe('');
    });

    it('an unknown zone reads as the runtime\'s own, as eamClock does', () => {
        const unknown = noticeMetaWords({ kind: 'incident', startsAt: '2026-10-04T10:40:00Z', endsAt: null, createdAt: null }, NOW, { timezone: 'Not/AZone' });
        const runtime = noticeMetaWords({ kind: 'incident', startsAt: '2026-10-04T10:40:00Z', endsAt: null, createdAt: null }, NOW, {});
        expect(unknown).toBe(runtime);
    });
});

describe('formatNoticeDuration and formatNoticeDay — the changelog\'s words', () => {
    it('durations', () => {
        const cases: Array<[number, string]> = [
            [-MIN, 'under a minute'], [0, 'under a minute'], [59_999, 'under a minute'], [MIN, '1m'], [40 * MIN, '40m'], [59 * MIN, '59m'],
            [HOUR, '1h'], [2 * HOUR + 14 * MIN, '2h 14m'], [23 * HOUR + 59 * MIN, '23h 59m'], [DAY, '1d'], [DAY + 3 * HOUR, '1d 3h'],
            [DAY + 3 * HOUR + 59 * MIN, '1d 3h'], [NaN, 'under a minute'],
        ];
        for (const [ms, words] of cases) expect(formatNoticeDuration(ms), String(ms)).toBe(words);
    });

    it('days', () => {
        expect(formatNoticeDay('2026-09-19T10:00:00Z', NOW, { timezone: 'UTC' })).toBe('19 Sep');
        expect(formatNoticeDay('2026-09-19T23:30:00Z', NOW, { timezone: 'Asia/Tokyo' })).toBe('20 Sep');
        expect(formatNoticeDay('2025-09-19T10:00:00Z', NOW, { timezone: 'UTC' })).toBe('19 Sep 2025');
        expect(formatNoticeDay(null, NOW)).toBe('·');
        expect(formatNoticeDay('when', NOW)).toBe('·');
    });
});
