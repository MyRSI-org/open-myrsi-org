// lib/eam.ts — the emergency action message's pure half: who receives, the message rule, the clocks, what a member's
// screen shows, the delivery states and their reasons, and the wire names. Every lane codes against these, so each
// rule is held here by behaviour: the receive rule against the 16.0 code it replaces, over the whole permission
// catalogue; the message rule over the inputs a composer and a stale tab can send; the surfaces over every state a
// thread passes through.

import { describe, it, expect } from 'vitest';
import {
    EAM_SEND_PERMISSION, EAM_RECEIVE_PERMISSION, EAM_RECEIVE_GRANTS, canReceiveEam,
    EAM_LINE_KINDS, EAM_TEMPLATE_KEYS, EAM_PUSH_STATES, EAM_APP_STATES, EAM_DISCORD_OUTCOMES, EAM_DISCORD_PING_WORDS,
    EAM_DISCORD_ROLE_RE, isEamDiscordPing, isEamLineKind, isEamTemplateKey, isEamPushState, isEamAppState, isEamDiscordOutcome,
    EAM_ID_RE, isEamId,
    EAM_TEMPLATES, EAM_TEMPLATE_BY_KEY, applyTemplate, templateKeyOf,
    EAM_BODY_MAX, eamBodyLength, normaliseEamBody, EAM_BODY_REFUSALS, eamBodyParts, eamHeadline,
    EAM_MERGE_MS, EAM_INFLIGHT_MS, EAM_LIVE_MS, EAM_STOOD_DOWN_SHOW_MS, EAM_RETENTION_DAYS, EAM_RATE_WARN_AT,
    EAM_TONE_FRESH_MS, EAM_PUSH_TTL_S, EAM_RECIPIENT_CAP, EAM_LIVE_LINES_MAX,
    EAM_MERGE_SECS, EAM_INFLIGHT_SECS, EAM_LIVE_SECS,
    eamIsLive, eamSurfaceFor,
    EAM_DELIVERY_STATES, EAM_DELIVERY_STATE_RANK, eamDeliveryStateOf, eamPushStateOf,
    EAM_REASON_CODES, EAM_REASONS, EAM_ON_NET_SUFFIX, eamReasonOf,
    EAM_ACTIONS, EAM_SUBSETS, EAM_UPDATE_EVENT, eamPushTag, EAM_SW_MESSAGE, eamAddress,
} from '../lib/eam';
import type { EamPushState, EamAppState, EamDeliveryState } from '../lib/eam';
import type { LiveEam } from '../types';
import { hasAnyStaffViewPerm, STAFF_VIEW_PERMS } from '../lib/staffPerms';
import { PERMISSION_SATISFIED_BY } from '../lib/permissionImplications';
import { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } from '../lib/db/seeder';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { ROSTER_CAP } from '../lib/db/users';
import { resolveStatus } from '../lib/statusVocabulary';
import { isNotificationLink } from '../lib/notificationSpine';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

// ── 1. who receives ─────────────────────────────────────────────────────────────────────────────

/** The rule the 16.0 code applied (api/actions/user.ts user:get_active_eam, AlertsCard, SessionContext). */
const rule160 = (p: readonly string[] | null | undefined): boolean =>
    hasAnyStaffViewPerm(p ? [...p] : undefined) || !!p?.includes('user:receive:eam');

const CATALOGUE = [...permissionCatalogue()].sort();
const LADDER = [...new Set(Object.entries(PERMISSION_SATISFIED_BY).flatMap(([k, v]) => [k, ...v]))];

describe('canReceiveEam is the 16.0 receive rule, for every permission set', () => {
    it('reads the catalogue it is checked over (vacuity anchor)', () => {
        expect(CATALOGUE.length).toBeGreaterThan(80);
        expect(CATALOGUE).toContain(EAM_RECEIVE_PERMISSION);
        expect(CATALOGUE).toContain(EAM_SEND_PERMISSION);
    });

    it('agrees on every single permission (catalogue, staff list, ladder, strangers): both rules are "one held grant in a fixed set"', () => {
        const singles = [...new Set([...CATALOGUE, ...STAFF_VIEW_PERMS, ...LADDER, 'nonsense:perm', 'user:receive', ''])];
        const differ = singles.filter((p) => canReceiveEam([p]) !== rule160([p]));
        expect(differ).toEqual([]);
        // a rule of that shape is decided by its singletons; the empty set and no set at all are the base case
        for (const none of [[], null, undefined] as const) expect(canReceiveEam(none)).toBe(false);
        for (const none of [[], null, undefined] as const) expect(rule160(none)).toBe(false);
    });

    it('agrees on every seeded role, and on 2,000 random grant sets', () => {
        const roles: Record<string, readonly string[]> = {
            Member: MEMBER_DEFAULT_PERMS, Dispatcher: DISPATCHER_DEFAULT_PERMS, Admin: CATALOGUE, Client: CLIENT_DEFAULT_PERMS,
        };
        expect(Object.fromEntries(Object.entries(roles).map(([n, p]) => [n, canReceiveEam(p)])))
            .toEqual({ Member: true, Dispatcher: true, Admin: true, Client: false });
        for (const p of Object.values(roles)) expect(canReceiveEam(p)).toBe(rule160(p));
        let seed = 1013;
        const rand = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const pool = [...CATALOGUE, ...LADDER];
        for (let i = 0; i < 2000; i++) {
            const set = Array.from({ length: Math.floor(rand() * 5) }, () => pool[Math.floor(rand() * pool.length)]);
            expect(canReceiveEam(set), set.join(',')).toBe(rule160(set));
        }
    });

    it('a grant that reaches a staff view only through the ladder still receives (academy:manage, intel:view:clearance)', () => {
        expect(canReceiveEam(['academy:manage'])).toBe(true);
        expect(canReceiveEam(['intel:view:clearance'])).toBe(true);
        expect(EAM_RECEIVE_GRANTS).toEqual(expect.arrayContaining(['academy:manage', 'intel:view:clearance', EAM_RECEIVE_PERMISSION, ...STAFF_VIEW_PERMS]));
    });

    it('the receive set holds each grant once, never the send permission, and nothing a Client is seeded with', () => {
        expect(new Set(EAM_RECEIVE_GRANTS).size).toBe(EAM_RECEIVE_GRANTS.length);
        expect(EAM_RECEIVE_GRANTS).not.toContain(EAM_SEND_PERMISSION);
        expect(EAM_RECEIVE_GRANTS.filter((g) => CLIENT_DEFAULT_PERMS.includes(g))).toEqual([]);
        // holding only the send permission does not make a member receive (the snapshot still writes the sender's own row)
        expect(canReceiveEam([EAM_SEND_PERMISSION])).toBe(false);
    });
});

// ── 2. the vocabularies and their guards ─────────────────────────────────────────────────────────

describe('the vocabularies', () => {
    it('each guard admits exactly its list, case and spacing included', () => {
        const lists: ReadonlyArray<readonly [readonly string[], (v: unknown) => boolean]> = [
            [EAM_LINE_KINDS, isEamLineKind], [EAM_TEMPLATE_KEYS, isEamTemplateKey], [EAM_PUSH_STATES, isEamPushState],
            [EAM_APP_STATES, isEamAppState], [EAM_DISCORD_OUTCOMES, isEamDiscordOutcome],
        ];
        for (const [list, guard] of lists) {
            expect(new Set(list).size).toBe(list.length);
            for (const w of list) {
                expect(guard(w), w).toBe(true);
                expect(guard(w.toUpperCase()), w).toBe(false);
                expect(guard(` ${w}`), w).toBe(false);
            }
            for (const bad of ['', 'x', null, undefined, 1, {}]) expect(guard(bad)).toBe(false);
        }
    });

    it('a Discord ping is one of the three words or a role id (17-20 digits)', () => {
        for (const w of EAM_DISCORD_PING_WORDS) expect(isEamDiscordPing(w)).toBe(true);
        for (const id of ['1'.repeat(17), '1'.repeat(19), '1'.repeat(20)]) expect(isEamDiscordPing(id)).toBe(true);
        for (const bad of ['1'.repeat(16), '1'.repeat(21), '<@&123456789012345678>', '@here', 'Here', '', null]) expect(isEamDiscordPing(bad), String(bad)).toBe(false);
        expect(EAM_DISCORD_ROLE_RE.test('12345678901234567a')).toBe(false);
    });

    it('a thread id is a uuid, any case', () => {
        expect(isEamId('7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b')).toBe(true);
        expect(isEamId('7F1C2A9E-5B1D-4C7E-9A2B-6D8E1F4A7C3B')).toBe(true);
        for (const bad of ['7f1c2a9e5b1d4c7e9a2b6d8e1f4a7c3b', '7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3', '../etc', '', null, 42]) expect(isEamId(bad), String(bad)).toBe(false);
        expect(EAM_ID_RE.test(' 7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b')).toBe(false);
    });
});

// ── 3. the templates ─────────────────────────────────────────────────────────────────────────────

describe('the six templates ("Fill it in for me")', () => {
    it('one per key, in the key order, each writing its own chip\'s words into the field', () => {
        expect(EAM_TEMPLATES.map((t) => t.key)).toEqual([...EAM_TEMPLATE_KEYS]);
        expect(new Set(EAM_TEMPLATES.map((t) => t.chip)).size).toBe(6);
        for (const t of EAM_TEMPLATES) {
            expect(EAM_TEMPLATE_BY_KEY[t.key]).toBe(t);
            expect(applyTemplate(t.key)).toBe(t.text);
            expect(t.text.startsWith(t.chip), t.key).toBe(true);
            // what a chip writes is a message the rule admits, once the composer's trailing space is trimmed
            expect(normaliseEamBody(t.text), t.key).toEqual({ ok: true, body: t.text.trim() });
        }
    });

    it('templateKeyOf keeps a template only while its words stand whole at the start', () => {
        for (const t of EAM_TEMPLATES) {
            expect(templateKeyOf(t.text), t.key).toBe(t.key);
            expect(templateKeyOf(`${t.text}Yela, grid 4.`), t.key).toBe(t.key);
            expect(templateKeyOf(`  ${t.text.toUpperCase()}`), t.key).toBe(null);
            expect(templateKeyOf(`Now: ${t.text}`), t.key).toBe(null);
        }
        expect(templateKeyOf('Regroup on me atom')).toBe(null);
        expect(templateKeyOf('Regroup on me at\n\nStanton')).toBe('regroup');
        expect(templateKeyOf('Break off and RTB.Now')).toBe(null);
        expect(templateKeyOf('')).toBe(null);
    });
});

// ── 4. the message rule ──────────────────────────────────────────────────────────────────────────

describe('normaliseEamBody: collapse, trim, refuse, never truncate', () => {
    it('collapses every whitespace run (newlines, tabs, no-break and line separators) to one space and trims', () => {
        expect(normaliseEamBody('  Break off\n\tand   RTB.  ')).toEqual({ ok: true, body: 'Break off and RTB.' });
        expect(normaliseEamBody('Regroup on me\r\nat Yela.')).toEqual({ ok: true, body: 'Regroup on me at Yela.' });
        expect(normaliseEamBody('　Medical, all hands.﻿')).toEqual({ ok: true, body: 'Medical, all hands.' });
    });

    it('nothing to send is "empty" — whitespace only, or not a string at all (a stale tab\'s missing field)', () => {
        for (const raw of ['', '   ', '\n\t\r ', '  ', undefined, null, 42, {}, ['RTB']]) {
            expect(normaliseEamBody(raw), JSON.stringify(raw)).toEqual({ ok: false, reason: 'empty' });
        }
    });

    it('Whitespace controls are collapsed, not refused', () => {
        for (const raw of ['a\u0000b', 'a\u0007b', 'a\u001bb', 'a\u001cb', 'a\u001fb', 'a\u007fb', 'a\u0080b', 'a\u0085b', 'a\u009fb', 'a\ud800b', 'a\udc00b', 'RTB\ud83d']) {
            expect(normaliseEamBody(raw), JSON.stringify(raw)).toEqual({ ok: false, reason: 'control' });
        }
        expect(normaliseEamBody('a\tb\nc\u000bd\u000ce\rf')).toEqual({ ok: true, body: 'a b c d e f' });
        for (const fine of ['Ünïcødé', '頻道 2', 'RTB \u{1F680}', 'a b', 'a​b']) expect(normaliseEamBody(fine).ok, fine).toBe(true);
    });

    it('140 characters as Postgres counts them (code points): at the bound admitted, one past refused, never cut', () => {
        expect(EAM_BODY_MAX).toBe(140);
        expect(normaliseEamBody('x'.repeat(140))).toEqual({ ok: true, body: 'x'.repeat(140) });
        expect(normaliseEamBody('x'.repeat(141))).toEqual({ ok: false, reason: 'too_long' });
        const rocket = '\u{1F680}';
        expect(rocket.repeat(140).length).toBe(280);
        expect(eamBodyLength(rocket.repeat(140))).toBe(140);
        expect(normaliseEamBody(rocket.repeat(140))).toEqual({ ok: true, body: rocket.repeat(140) });
        expect(normaliseEamBody(rocket.repeat(141))).toEqual({ ok: false, reason: 'too_long' });
        // counted after collapsing: 300 characters typed, 139 after the spaces fold
        const spaced = 'x' + ' '.repeat(3) + 'y '.repeat(68) + 'z';
        const got = normaliseEamBody(spaced);
        expect(got.ok && got.body.length).toBe(139);
        // the refusal carries no body: there is nothing cut short to send by mistake
        expect(normaliseEamBody('x'.repeat(500))).not.toHaveProperty('body');
    });

    it('each refusal has its words, the 140 among them', () => {
        expect(EAM_BODY_REFUSALS.too_long).toContain(String(EAM_BODY_MAX));
        for (const words of Object.values(EAM_BODY_REFUSALS)) expect(words).toMatch(/^[A-Z][^—]*\.$/);
    });
});

describe('the headline: up to the first sentence end', () => {
    it('stops at . ! or ? followed by a space or the end, and keeps the stop', () => {
        expect(eamBodyParts('Break off and RTB. Regroup at Port Olisar.')).toEqual({ headline: 'Break off and RTB.', rest: 'Regroup at Port Olisar.' });
        expect(eamBodyParts('Hostile contact! Break off.')).toEqual({ headline: 'Hostile contact!', rest: 'Break off.' });
        expect(eamBodyParts('Regroup on me at 3.5 km from Yela.')).toEqual({ headline: 'Regroup on me at 3.5 km from Yela.', rest: '' });
        expect(eamBodyParts('Stand by... RTB now.')).toEqual({ headline: 'Stand by...', rest: 'RTB now.' });
        expect(eamBodyParts('No stop at all')).toEqual({ headline: 'No stop at all', rest: '' });
        expect(eamHeadline('Medical, all hands. Bring the Cutlass.')).toBe('Medical, all hands.');
    });
});

// ── 5. the clocks ────────────────────────────────────────────────────────────────────────────────

describe('the clocks', () => {
    it('are constants in the units their readers take', () => {
        expect([EAM_MERGE_MS, EAM_INFLIGHT_MS, EAM_LIVE_MS, EAM_STOOD_DOWN_SHOW_MS]).toEqual([600_000, 30_000, 10_800_000, 900_000]);
        expect([EAM_MERGE_SECS, EAM_INFLIGHT_SECS, EAM_LIVE_SECS]).toEqual([600, 30, 10_800]);
        expect([EAM_RETENTION_DAYS, EAM_RATE_WARN_AT, EAM_TONE_FRESH_MS, EAM_PUSH_TTL_S, EAM_LIVE_LINES_MAX])
            .toEqual([90, 3, 600_000, 600, 20]);
        expect(Number.isInteger(EAM_MERGE_SECS) && Number.isInteger(EAM_LIVE_SECS)).toBe(true);
    });

    it('the recipient cap is the roster\'s ceiling (lib/db/users.ts ROSTER_CAP), restated for the client bundle', () => {
        expect(EAM_RECIPIENT_CAP).toBe(ROSTER_CAP);
    });
});

const T0 = Date.parse('2026-10-02T10:00:00.000Z');
const at = (ms: number): string => new Date(ms).toISOString();

describe('eamIsLive: 3 h after the last line, or 15 min after a stand-down', () => {
    it('the bounds are strict, as the stand-down\'s SQL is', () => {
        const head = { lastLineAt: at(T0), stoodDownAt: null };
        expect(eamIsLive(head, T0)).toBe(true);
        expect(eamIsLive(head, T0 + EAM_LIVE_MS - 1)).toBe(true);
        expect(eamIsLive(head, T0 + EAM_LIVE_MS)).toBe(false);
        const sd = { lastLineAt: at(T0 + 60_000), stoodDownAt: at(T0 + 60_000) };
        expect(eamIsLive(sd, T0 + 60_000 + EAM_STOOD_DOWN_SHOW_MS - 1)).toBe(true);
        expect(eamIsLive(sd, T0 + 60_000 + EAM_STOOD_DOWN_SHOW_MS)).toBe(false);
        // a stand-down cuts the 3 hours short
        expect(eamIsLive(sd, T0 + 60 * 60_000)).toBe(false);
    });

    it('reads Postgres\'s own timestamps (microseconds, an offset), and never guesses "live" from a time it cannot read', () => {
        expect(eamIsLive({ lastLineAt: '2026-10-02T10:00:00.123456+00:00', stoodDownAt: null }, T0 + 1000)).toBe(true);
        expect(eamIsLive({ lastLineAt: '2026-10-02 12:00:00+02', stoodDownAt: null }, T0 + 1000)).toBe(true);
        expect(eamIsLive({ lastLineAt: 'not a time', stoodDownAt: null }, T0)).toBe(false);
        expect(eamIsLive({ lastLineAt: at(T0), stoodDownAt: 'not a time' }, T0)).toBe(false);
        expect(eamIsLive({ lastLineAt: at(T0), stoodDownAt: null }, Number.NaN)).toBe(false);
    });
});

// ── 6. what a member's screen shows ──────────────────────────────────────────────────────────────

const PERSON = { id: 7, name: 'Kael' };
function liveEam(p: { rev?: number; updatedAt?: string; live?: boolean; stoodDown?: LiveEam['stoodDown']; ackedRev?: number | null; sender?: boolean } = {}): LiveEam {
    return {
        id: '7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b', rev: p.rev ?? 1, sentAt: at(T0), updatedAt: p.updatedAt ?? at(T0), live: p.live ?? true,
        lines: [], stoodDown: p.stoodDown ?? null, you: { ackedRev: p.ackedRev ?? null, sender: p.sender ?? false }, acks: { count: 0, of: 3 },
    };
}

describe('eamSurfaceFor: takeover, band or nothing', () => {
    const now = T0 + 60_000;
    it('a recipient who has not acknowledged gets the takeover; once they have, the band', () => {
        expect(eamSurfaceFor(liveEam(), now)).toBe('takeover');
        expect(eamSurfaceFor(liveEam({ ackedRev: 1 }), now)).toBe('band');
    });

    it('a merge (an update line) never re-opens a takeover for someone who acknowledged', () => {
        expect(eamSurfaceFor(liveEam({ rev: 2, updatedAt: at(T0 + 30_000), ackedRev: 1 }), now)).toBe('band');
        // …though someone who never acknowledged still has the takeover, updated in place
        expect(eamSurfaceFor(liveEam({ rev: 2, updatedAt: at(T0 + 30_000) }), now)).toBe('takeover');
    });

    it('the sender gets the band for their own message', () => {
        expect(eamSurfaceFor(liveEam({ sender: true, ackedRev: 1 }), now)).toBe('band');
        expect(eamSurfaceFor(liveEam({ sender: true, ackedRev: null }), now)).toBe('band');
    });

    it('a stand-down re-opens the takeover for everyone who acknowledged an earlier revision, the sender included', () => {
        const stoodDown = { at: at(T0 + 30_000), by: PERSON, rev: 2 };
        const sd = (p: { ackedRev: number | null; sender?: boolean }) => eamSurfaceFor(liveEam({ rev: 2, updatedAt: at(T0 + 30_000), stoodDown, ...p }), now);
        expect(sd({ ackedRev: 1 })).toBe('takeover');
        expect(sd({ ackedRev: null })).toBe('takeover');
        expect(sd({ ackedRev: 1, sender: true })).toBe('takeover');
        // whoever stood it down is acknowledged at its revision: the band
        expect(sd({ ackedRev: 2 })).toBe('band');
    });

    it('nothing once the thread is not live: by the server\'s word, or by the clock since', () => {
        expect(eamSurfaceFor(liveEam({ live: false }), now)).toBe('none');
        expect(eamSurfaceFor(liveEam({ updatedAt: at(T0) }), T0 + EAM_LIVE_MS)).toBe('none');
        expect(eamSurfaceFor(liveEam({ updatedAt: at(T0) }), T0 + EAM_LIVE_MS - 1)).toBe('takeover');
        const stoodDown = { at: at(T0), by: PERSON, rev: 2 };
        expect(eamSurfaceFor(liveEam({ rev: 2, stoodDown, ackedRev: 2 }), T0 + EAM_STOOD_DOWN_SHOW_MS - 1)).toBe('band');
        expect(eamSurfaceFor(liveEam({ rev: 2, stoodDown, ackedRev: 1 }), T0 + EAM_STOOD_DOWN_SHOW_MS)).toBe('none');
        expect(eamSurfaceFor(liveEam({ updatedAt: 'garbled' }), now)).toBe('none');
    });
});

// ── 7. delivery: states, order, reasons ──────────────────────────────────────────────────────────

const ALL_STATES = EAM_PUSH_STATES.flatMap((push: EamPushState) => EAM_APP_STATES.flatMap((app: EamAppState) =>
    [null, 1, 3].map((ackedRev) => ({ push, app, ackedRev }))));

describe('a recipient\'s delivery state', () => {
    it('is strongest first: acknowledged, seen, delivered (the app\'s receipt or a push the service took), not reached', () => {
        expect(eamDeliveryStateOf({ push: 'failed', app: 'none', ackedRev: 1 })).toBe('acknowledged');
        expect(eamDeliveryStateOf({ push: 'accepted', app: 'seen', ackedRev: null })).toBe('seen');
        expect(eamDeliveryStateOf({ push: 'no_device', app: 'delivered', ackedRev: null })).toBe('delivered');
        expect(eamDeliveryStateOf({ push: 'accepted', app: 'none', ackedRev: null })).toBe('delivered');
        for (const push of ['pending', 'no_device', 'gone', 'failed', 'unknown'] as const) {
            expect(eamDeliveryStateOf({ push, app: 'none', ackedRev: null }), push).toBe('not_reached');
        }
    });

    it('the rank orders the states as listed (state_rank: 3, 2, 1, 0), and every state is reached', () => {
        const ranks = EAM_DELIVERY_STATES.map((s: EamDeliveryState) => EAM_DELIVERY_STATE_RANK[s]);
        expect(ranks).toEqual([3, 2, 1, 0]);
        expect(new Set(ALL_STATES.map(eamDeliveryStateOf))).toEqual(new Set(EAM_DELIVERY_STATES));
    });

    it('the delivery list\'s sort (rank, then member) puts not reached first and leaves the acknowledged out', () => {
        const rows = ALL_STATES.map((s, i) => ({ ...s, userId: 100 - i }));
        const listed = rows.filter((r) => r.ackedRev === null)
            .sort((a, b) => EAM_DELIVERY_STATE_RANK[eamDeliveryStateOf(a)] - EAM_DELIVERY_STATE_RANK[eamDeliveryStateOf(b)] || a.userId - b.userId);
        expect(eamDeliveryStateOf(listed[0])).toBe('not_reached');
        expect(eamDeliveryStateOf(listed[listed.length - 1])).toBe('seen');
        expect(listed.some((r) => eamDeliveryStateOf(r) === 'acknowledged')).toBe(false);
    });
});

describe('eamPushStateOf: the transport\'s report, read without guessing', () => {
    it('maps each outcome', () => {
        expect(eamPushStateOf({ devices: 0, accepted: 0, gone: 0, failed: 0 })).toBe('no_device');
        expect(eamPushStateOf({ devices: 3, accepted: 1, gone: 1, failed: 1 })).toBe('accepted');
        expect(eamPushStateOf({ devices: 2, accepted: 0, gone: 2, failed: 0 })).toBe('gone');
        expect(eamPushStateOf({ devices: 2, accepted: 0, gone: 1, failed: 1 })).toBe('failed');
        expect(eamPushStateOf({ devices: 1, accepted: 0, gone: 0, failed: 1 })).toBe('failed');
    });

    it('a member whose subscriptions could not be read, or who is not in the report, is unknown — and so is a tuple that does not add up', () => {
        expect(eamPushStateOf(undefined)).toBe('unknown');
        expect(eamPushStateOf(undefined, true)).toBe('unknown');
        expect(eamPushStateOf({ devices: 1, accepted: 1, gone: 0, failed: 0 }, true)).toBe('unknown');
        expect(eamPushStateOf({ devices: 3, accepted: 0, gone: 1, failed: 0 })).toBe('unknown');
    });
});

describe('the reasons of "Who didn\'t get it"', () => {
    it('every listed member has one, the acknowledged none, and every code is reachable', () => {
        for (const s of ALL_STATES) {
            const code = eamReasonOf(s);
            if (s.ackedRev !== null) expect(code).toBeNull();
            else expect(EAM_REASON_CODES).toContain(code);
        }
        expect(new Set(ALL_STATES.map(eamReasonOf).filter((c) => c !== null))).toEqual(new Set(EAM_REASON_CODES));
    });

    it('the reason matches the state it explains: the app\'s receipt before the push, the push state otherwise', () => {
        expect(eamReasonOf({ push: 'accepted', app: 'seen', ackedRev: null })).toBe('seen');
        expect(eamReasonOf({ push: 'accepted', app: 'delivered', ackedRev: null })).toBe('app_delivered');
        expect(eamReasonOf({ push: 'accepted', app: 'none', ackedRev: null })).toBe('push_accepted');
        expect(eamReasonOf({ push: 'no_device', app: 'none', ackedRev: null })).toBe('no_device');
        expect(eamReasonOf({ push: 'gone', app: 'none', ackedRev: null })).toBe('gone');
        expect(eamReasonOf({ push: 'failed', app: 'none', ackedRev: null })).toBe('push_failed');
        expect(eamReasonOf({ push: 'unknown', app: 'none', ackedRev: null })).toBe('push_unknown');
        expect(eamReasonOf({ push: 'pending', app: 'none', ackedRev: null })).toBe('push_pending');
    });

    it('no reason states a time or a presence (the app knows neither)', () => {
        for (const words of [...Object.values(EAM_REASONS), EAM_ON_NET_SUFFIX]) {
            expect(words, words).not.toMatch(/\d|\bago\b|minute|hour|online|offline|signed|wasn't open|was open|last seen/i);
            expect(words).toMatch(/^[A-Z].*\.$/);
        }
    });
});

// ── 8. the wire ──────────────────────────────────────────────────────────────────────────────────

describe('the wire names', () => {
    const HEAD = '7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b';
    it('every action is in broadcast: (the Client-denied namespace), every subset is eam_*', () => {
        expect(Object.values(EAM_ACTIONS).every((a) => a.startsWith('broadcast:'))).toBe(true);
        expect(new Set(Object.values(EAM_ACTIONS)).size).toBe(5);
        expect(Object.values(EAM_SUBSETS)).toEqual(['eam_live', 'eam_log', 'eam_delivery', 'eam_thread']);
        expect(EAM_UPDATE_EVENT).toBe('eam_update');
    });

    it('one push tag per thread; the 1c address is a link the notification spine accepts', () => {
        expect(eamPushTag(HEAD)).toBe(`eam-${HEAD}`);
        expect(eamPushTag(HEAD)).not.toBe(eamPushTag('0f3c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b'));
        expect(eamAddress(HEAD)).toBe(`?eam=${HEAD}`);
        expect(isNotificationLink(eamAddress(HEAD))).toBe(true);
        expect(EAM_SW_MESSAGE).toBe('myrsi:eam');
    });
});

// ── 9. the status words the delivery list renders ────────────────────────────────────────────────

describe('the four delivery words are registered, each under its hue', () => {
    it('Acknowledged ok, Seen neutral, Delivered only warn, Not reached alert — and Delivered keeps the marketplace\'s ok', () => {
        expect(['Acknowledged', 'Seen', 'Delivered only', 'Not reached'].map((w) => [resolveStatus(w).word, resolveStatus(w).tone, resolveStatus(w).registered]))
            .toEqual([['Acknowledged', 'ok', true], ['Seen', 'neutral', true], ['Delivered only', 'warn', true], ['Not reached', 'alert', true]]);
        expect(resolveStatus('Delivered').tone).toBe('ok');
        expect(resolveStatus('Unreachable').registered).toBe(false);
    });
});
