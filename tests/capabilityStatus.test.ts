// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    CAPABILITY_KEYS, CAPABILITY_LABELS, CAPABILITY_STATE_SPEC, CAPABILITY_STATES, capabilityLineWords, capabilityRowWords, capabilityStatusOf,
    checkedWords, landCapabilityStatus,
    type CapabilityFacts, type CapabilityKey, type CapabilityRow, type CapabilityState, type EamFacts, type StatusNotice,
} from '../lib/capabilityStatus';

type EamRoute = EamFacts['route'];

// =============================================================================
// The status page's rows, pure. Every state, could-not-check never NORMAL, a frozen row always carrying its time, the notice
// taking its rows, the count only to a sender and the part names only to admin:access.
// =============================================================================

const AT = '2026-11-21T08:48:00.000Z';
const BEAT = '2026-11-21T08:40:00.000Z';
const base = (over: Partial<CapabilityFacts> = {}): CapabilityFacts => ({
    checkedAt: '2026-11-21T09:00:00.000Z',
    livekit: { state: 'live', complete: true },
    discord: { state: 'read', on: true, seen: true, heartbeatAt: BEAT, nets: 2 },
    starComms: { state: 'read', nets: 0 },
    eam: { pushConfigured: true, route: 'set', audience: 'read', unreachable: 18 },
    database: { down: false, since: null },
    notices: [],
    ...over,
});
const MEMBER = { sender: false, admin: false };
const rowOf = (f: CapabilityFacts, key: CapabilityKey, viewer = MEMBER): CapabilityRow => capabilityStatusOf(f, viewer).rows.find((r) => r.key === key)!;
/** The reader's now: the same UTC day as AT and BEAT, so their times read bare. */
const NOW = Date.parse('2026-11-21T09:00:40.000Z');
const words = (r: CapabilityRow) => capabilityRowWords(r, 'UTC', NOW);
const DISCORD_ONLY_LIVEKIT = { state: 'read' as const, on: false, seen: false, heartbeatAt: null, nets: 0 };

describe('the five rows', () => {
    it('in the canvas order, with the canvas labels, all NORMAL when everything answers', () => {
        const s = capabilityStatusOf(base(), MEMBER);
        expect(s.rows.map((r) => r.key)).toEqual([...CAPABILITY_KEYS]);
        expect(s.rows.map((r) => CAPABILITY_LABELS[r.key])).toEqual(['Talking on voice', "Seeing who's on a net", 'Moving someone between nets', 'Emergency messages', 'Everything else']);
        expect(s.rows.map((r) => r.state)).toEqual(['normal', 'normal', 'normal', 'normal', 'normal']);
        expect(s.checkedAt).toBe('2026-11-21T09:00:00.000Z');
    });

    it('only NORMAL is green', () => {
        for (const st of CAPABILITY_STATES) expect(CAPABILITY_STATE_SPEC[st].tone === 'ok', st).toBe(st === 'normal');
    });
});

describe('Talking on voice', () => {
    it('unreadable is COULD NOT CHECK; none is NOT SET UP in words', () => {
        expect(rowOf(base({ livekit: { state: 'unavailable', lastLiveAt: AT } }), 'voice').state).toBe('unchecked');
        const none = rowOf(base({ livekit: { state: 'not_configured' }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } }), 'voice');
        expect(none.state).toBe('not_set_up');
        expect(words(none)).toBe('Your org has not set up voice.');
    });
});

describe("Star Comms, which MyRSI doesn't check (16.0, the owner's 11-22 answer)", () => {
    const VOICE_ROWS: CapabilityKey[] = ['voice', 'presence', 'moves'];
    const NO_OTHER_VOICE = { livekit: { state: 'not_configured' } as const, discord: DISCORD_ONLY_LIVEKIT };

    it("an org whose voice is Star Comms alone is never told it has not set up voice: each voice row says MyRSI doesn't check it", () => {
        const f = base({ ...NO_OTHER_VOICE, starComms: { state: 'read', nets: 3 } });
        for (const key of VOICE_ROWS) {
            const r = rowOf(f, key);
            expect(r.state, key).toBe('not_set_up');
            expect(words(r), key).toBe("Your org talks on Star Comms, which MyRSI doesn't check.");
        }
        expect(JSON.stringify(capabilityStatusOf(f, MEMBER))).not.toMatch(/voice_none|presence_none|moves_none/);
    });

    it("beside our own nets each voice row keeps its state and adds that MyRSI doesn't check Star Comms", () => {
        const f = base({ starComms: { state: 'read', nets: 1 } });
        for (const key of VOICE_ROWS) {
            const r = rowOf(f, key);
            expect(r.state, key).toBe('normal');
            expect(r.lines.at(-1), key).toEqual({ kind: 'starcomms_also' });
            expect(words(r).endsWith("MyRSI doesn't check Star Comms voice."), key).toBe(true);
        }
        expect(rowOf(f, 'eam').lines.map((l) => l.kind)).not.toContain('starcomms_also');
    });

    it('our count of its nets failing is COULD NOT CHECK where the row would say no voice, and changes nothing beside a live net', () => {
        const alone = base({ ...NO_OTHER_VOICE, starComms: { state: 'unread' } });
        for (const key of VOICE_ROWS) {
            const r = rowOf(alone, key);
            expect(r.state, key).toBe('unchecked');
            expect(words(r), key).toBe("We couldn't check your org's Star Comms nets just now.");
        }
        const beside = base({ starComms: { state: 'unread' } });
        for (const key of VOICE_ROWS) expect(rowOf(beside, key)).toEqual(rowOf(base(), key));
    });

    it('none, read, is still NOT SET UP "Your org has not set up voice."', () => {
        expect(words(rowOf(base({ ...NO_OTHER_VOICE, starComms: { state: 'read', nets: 0 } }), 'presence'))).toBe('Your org has not set up voice.');
    });
});

describe('our own read of Discord, and the bot off', () => {
    it('our read of the Discord side failing is said as ours: Talking COULD NOT CHECK, Moving says it could not check, never "not set up" or "can\'t be moved"', () => {
        const f = base({ livekit: { state: 'not_configured' }, discord: { state: 'unread' } });
        const voice = rowOf(f, 'voice');
        expect(voice.state).toBe('unchecked');
        expect(words(voice)).toBe("We couldn't check your org's Discord voice just now.");
        const moves = rowOf(base({ discord: { state: 'unread' } }), 'moves');
        expect(moves.state).toBe('ask');
        expect(words(moves)).toBe("We couldn't check Discord just now. Ours still can. The board only offers a move where it works.");
    });

    it('the bot off with Discord nets bound: Talking says the org talks on Discord, beside Moving\'s Discord words', () => {
        const f = base({ livekit: { state: 'not_configured' }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 2 } });
        expect(words(rowOf(f, 'voice'))).toBe("Your org talks on Discord, which MyRSI doesn't carry.");
        expect(words(rowOf(f, 'moves'))).toBe('Discord nets are moved in Discord itself.');
    });

    it('the bot off with Discord nets bound: a Discord incident leaves the LiveKit board\'s Seeing and Moving as they are', () => {
        const discordDown: StatusNotice = { kind: 'incident', component: 'discord', title: 'Discord is down', stillWorks: 'Everything in MyRSI still works.', startsAt: AT };
        const f = base({ notices: [discordDown], discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 2 } });
        expect(rowOf(f, 'presence').state).toBe('normal');
        expect(rowOf(f, 'moves').state).toBe('normal');
    });
});

describe("Seeing who's on a net", () => {
    it('our nets unreadable: FROZEN with the time they were last read', () => {
        const r = rowOf(base({ livekit: { state: 'unavailable', lastLiveAt: AT }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } }), 'presence');
        expect(r.state).toBe('frozen');
        expect(r.since).toBe(AT);
        expect(words(r)).toBe('Numbers are from 08:48 and will not move. Ask on voice instead of trusting the board.');
    });

    it('after a restart the frozen row still carries its time key, null, and says it cannot say since when', () => {
        const r = rowOf(base({ livekit: { state: 'unavailable', lastLiveAt: null }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } }), 'presence');
        expect(r.state).toBe('frozen');
        expect(r).toHaveProperty('since', null);
        expect(words(r)).toContain("we can't say since when");
    });

    it('the worker unseen with ours live: PARTLY, saying when we lost sight of Discord', () => {
        const r = rowOf(base({ discord: { state: 'read', on: true, seen: false, heartbeatAt: BEAT, nets: 2 } }), 'presence');
        expect(r.state).toBe('partly');
        expect(words(r)).toBe('Our nets are live. We lost sight of Discord nets at 08:40. Ask on voice instead of trusting the board.');
    });

    it('Discord alone and unseen: FROZEN at the last heartbeat', () => {
        const r = rowOf(base({ livekit: { state: 'not_configured' }, discord: { state: 'read', on: true, seen: false, heartbeatAt: BEAT, nets: 1 } }), 'presence');
        expect(r.state).toBe('frozen');
        expect(r.since).toBe(BEAT);
    });

    it('some rooms unread: PARTLY; a bot with no bound net is not watched, so it says nothing', () => {
        expect(rowOf(base({ livekit: { state: 'live', complete: false } }), 'presence').state).toBe('partly');
        expect(rowOf(base({ discord: { state: 'read', on: true, seen: false, heartbeatAt: null, nets: 0 } }), 'presence').state).toBe('normal');
    });

    it('our read of the bot failing is never fine: COULD NOT CHECK alone, PARTLY beside live nets', () => {
        expect(rowOf(base({ livekit: { state: 'not_configured' }, discord: { state: 'unread' } }), 'presence').state).toBe('unchecked');
        expect(rowOf(base({ discord: { state: 'unread' } }), 'presence').state).toBe('partly');
    });

    it('nothing set up: NOT SET UP', () => {
        expect(rowOf(base({ livekit: { state: 'not_configured' }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 3 } }), 'presence').state).toBe('not_set_up');
    });
});

describe('Moving someone between nets', () => {
    it('a Discord-carried net is NOT a reason to ask while the worker is seen (bot C)', () => {
        const r = rowOf(base(), 'moves');
        expect(r.state).toBe('normal');
        expect(words(r)).toBe('Anyone on a net can be moved.');
    });

    it('the worker unseen: ASK, DON\'T MOVE, ours still can', () => {
        const r = rowOf(base({ discord: { state: 'read', on: true, seen: false, heartbeatAt: BEAT, nets: 2 } }), 'moves');
        expect(r.state).toBe('ask');
        expect(words(r)).toBe("Discord-carried nets can't be moved right now. Ours still can. The board only offers a move where it works.");
    });

    it('our nets unreadable: ASK; our read of the bot failing: ASK', () => {
        expect(rowOf(base({ livekit: { state: 'unavailable', lastLiveAt: AT } }), 'moves').state).toBe('ask');
        expect(rowOf(base({ discord: { state: 'unread' } }), 'moves').state).toBe('ask');
    });

    it('the bot off: our nets move and Discord nets are moved in Discord', () => {
        const r = rowOf(base({ discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 2 } }), 'moves');
        expect(r.state).toBe('normal');
        expect(words(r)).toContain('Discord nets are moved in Discord itself.');
    });
});

describe('Emergency messages', () => {
    it('no push on this server or no bot for the channel: PARTLY; the settings unread: COULD NOT CHECK', () => {
        expect(rowOf(base({ eam: { pushConfigured: false, route: 'not_set', audience: 'read', unreachable: 0 } }), 'eam').state).toBe('partly');
        expect(rowOf(base({ eam: { pushConfigured: true, route: 'no_bot', audience: 'read', unreachable: 0 } }), 'eam').state).toBe('partly');
        expect(rowOf(base({ eam: { pushConfigured: true, route: 'unread', audience: 'read', unreachable: 0 } }), 'eam').state).toBe('unchecked');
    });

    it('the channel gone from the guild: PARTLY, nothing will post; Discord refusing the listing: COULD NOT CHECK, never "posted"', () => {
        const gone = rowOf(base({ eam: { pushConfigured: true, route: 'gone', audience: 'read', unreachable: 0 } }), 'eam');
        expect(gone.state).toBe('partly');
        expect(words(gone)).toBe('Push and in-app are unaffected. Nothing will post to Discord: the channel is gone.');
        const unread = rowOf(base({ eam: { pushConfigured: true, route: 'unread', audience: 'read', unreachable: 0 } }), 'eam');
        expect(words(unread)).toBe("Push and in-app are unaffected. We couldn't check the Discord post just now.");
        expect(words(unread)).not.toContain('posted to Discord');
    });

    it('the count goes to a sender only, and a failed count is said, never 0', () => {
        const member = rowOf(base(), 'eam');
        expect(member.lines.some((l) => l.kind === 'eam_unreachable' || l.kind === 'eam_uncounted')).toBe(false);
        expect(words(member)).not.toMatch(/18/);
        const sender = rowOf(base(), 'eam', { sender: true, admin: false });
        expect(words(sender)).toContain('18 people have no push device and are not on a net. The composer will say so.');
        const uncounted = rowOf(base({ eam: { pushConfigured: true, route: 'set', audience: 'read', unreachable: null } }), 'eam', { sender: true, admin: false });
        expect(words(uncounted)).toContain("We couldn't count who has no push device.");
        expect(words(uncounted)).not.toMatch(/\b0\b/);
    });

    it('the audience the send needs unread: COULD NOT CHECK, never NORMAL, whatever the transports say; a sender is told it could not count', () => {
        const unread = (over: Partial<EamFacts>, notices: StatusNotice[] = []) =>
            rowOf(base({ notices, eam: { pushConfigured: true, route: 'set', audience: 'unread', unreachable: null, ...over } }), 'eam', { sender: true, admin: false });
        const plain = unread({});
        expect(plain.state).toBe('unchecked');
        expect(words(plain)).toBe("We couldn't check who one would reach just now, so sending may fail. We couldn't count who has no push device.");
        expect(words(plain)).not.toContain('unaffected');
        for (const route of ['not_set', 'set', 'no_bot', 'gone', 'unread'] as const) expect(unread({ route }).state, route).toBe('unchecked');
        const pushDown: StatusNotice = { kind: 'incident', component: 'push', title: 'Push is down', stillWorks: 'In-app works.', startsAt: AT };
        expect(unread({}, [pushDown]).state).toBe('unchecked');
        expect(words(unread({}, [pushDown]))).toMatch(/^Push is down\. In-app works\. We couldn't check who one would reach/);
    });

    describe('one carrier\'s notice leaves the row PARTLY: in-app always delivers', () => {
        const discordDown: StatusNotice = { kind: 'incident', component: 'discord', title: "Discord's gateway is out", stillWorks: 'Everything in MyRSI still works.', startsAt: AT };
        const pushDown: StatusNotice = { kind: 'incident', component: 'push', title: 'Push is not delivering', stillWorks: 'MyRSI itself still works.', startsAt: AT };
        const eamWith = (route: EamRoute, notices: StatusNotice[], pushConfigured = true) =>
            rowOf(base({ notices, eam: { pushConfigured, route, audience: 'read', unreachable: 0 } }), 'eam');

        it('a Discord incident with a channel set: PARTLY, push and in-app unaffected, never "posted to Discord too"', () => {
            const r = eamWith('set', [discordDown]);
            expect(r.state).toBe('partly');
            expect(words(r)).toBe("Discord's gateway is out. Everything in MyRSI still works. Push and in-app are unaffected.");
            expect(words(r)).not.toContain('posted to Discord');
            // No push keys on this server: still PARTLY, in-app said.
            expect(words(eamWith('set', [discordDown], false))).toBe("Discord's gateway is out. Everything in MyRSI still works. Phones and desktops won't ring right now. In-app still works.");
            // The channel gone is still said; a route unread is the notice's to explain.
            expect(words(eamWith('gone', [discordDown]))).toBe("Discord's gateway is out. Everything in MyRSI still works. Push and in-app are unaffected. Nothing will post to Discord: the channel is gone.");
            expect(words(eamWith('unread', [discordDown]))).toBe("Discord's gateway is out. Everything in MyRSI still works. Push and in-app are unaffected.");
            expect(eamWith('set', [{ ...discordDown, kind: 'degraded' }]).state).toBe('partly');
        });

        it('a Discord notice with no bot or no channel: the row is its own, untouched by the notice', () => {
            for (const route of ['no_bot', 'not_set'] as const) {
                const r = eamWith(route, [discordDown]);
                const without = eamWith(route, []);
                expect(r, route).toEqual(without);
                expect(r.lines.some((l) => l.kind === 'notice'), route).toBe(false);
            }
        });

        it('a push incident: PARTLY, in-app still works, the Discord post said where it posts', () => {
            const set = eamWith('set', [pushDown]);
            expect(set.state).toBe('partly');
            expect(words(set)).toBe('Push is not delivering. MyRSI itself still works. In-app still works. Each one is posted to Discord too.');
            expect(words(eamWith('not_set', [pushDown]))).toBe('Push is not delivering. MyRSI itself still works. In-app still works.');
            expect(words(eamWith('no_bot', [pushDown]))).toContain("In-app still works. Nothing will post to Discord: your bot isn't set up.");
            expect(eamWith('not_set', [{ ...pushDown, kind: 'degraded' }]).state).toBe('partly');
        });

        it('push and Discord both out: PARTLY, both notices, in-app still works', () => {
            const r = eamWith('set', [pushDown, discordDown]);
            expect(r.state).toBe('partly');
            expect(words(r)).toBe("Push is not delivering. MyRSI itself still works. Discord's gateway is out. Everything in MyRSI still works. In-app still works.");
        });

        it('only a database or platform notice takes the row whole, over any carrier\'s', () => {
            for (const component of ['database', 'platform'] as const) {
                const r = eamWith('set', [pushDown, discordDown, { ...pushDown, component, title: 'Saving is failing' }]);
                expect(r.state, component).toBe('down');
                expect(words(r), component).toBe('Saving is failing. MyRSI itself still works.');
            }
        });
    });
});

describe('Everything else', () => {
    it('the notices unread: COULD NOT CHECK; the database down: NOT WORKING with its time', () => {
        expect(rowOf(base({ notices: null }), 'rest').state).toBe('unchecked');
        const down = rowOf(base({ database: { down: true, since: AT } }), 'rest');
        expect(down.state).toBe('down');
        expect(words(down)).toBe('Saving has been unreliable since 08:48.');
    });
});

describe('a live notice takes its rows', () => {
    const notice = (kind: StatusNotice['kind'], component: StatusNotice['component']): StatusNotice =>
        ({ kind, component, title: 'Voice servers are unreachable', stillWorks: 'Discord nets still work.', startsAt: AT });

    const stateOf = (f: CapabilityFacts) => Object.fromEntries(capabilityStatusOf(f, MEMBER).rows.map((r) => [r.key, r.state]));
    const byKey = (f: CapabilityFacts) => Object.fromEntries(capabilityStatusOf(f, MEMBER).rows.map((r) => [r.key, r])) as Record<CapabilityKey, CapabilityRow>;

    it('a voice incident with no live Discord side turns voice, presence and moves whole, in the notice\'s words, and leaves the rest', () => {
        const f = base({ notices: [notice('incident', 'voice')], discord: DISCORD_ONLY_LIVEKIT });
        expect(stateOf(f)).toEqual({ voice: 'down', presence: 'down', moves: 'down', eam: 'normal', rest: 'normal' });
        expect(words(byKey(f).voice)).toBe('Voice servers are unreachable. Discord nets still work.');
        // The worker unseen is no live Discord side either.
        expect(stateOf(base({ notices: [notice('incident', 'voice')], discord: { state: 'read', on: true, seen: false, heartbeatAt: BEAT, nets: 2 } })).presence).toBe('down');
    });

    it('a voice incident while Discord nets are live: Seeing and Moving PARTLY, saying both', () => {
        const by = byKey(base({ notices: [notice('incident', 'voice')] }));
        expect([by.voice.state, by.presence.state, by.moves.state]).toEqual(['down', 'partly', 'partly']);
        expect(words(by.presence)).toBe('Voice servers are unreachable. Discord nets still work. Discord nets are live. Ask on voice instead of trusting the board.');
        expect(words(by.moves)).toBe('Voice servers are unreachable. Discord nets still work. Discord nets can still be moved.');
    });

    it('a Discord notice never turns a row the org does not run on Discord', () => {
        const discordDown: StatusNotice = { kind: 'incident', component: 'discord', title: 'Discord is down', stillWorks: 'Everything in MyRSI still works.', startsAt: AT };
        // LiveKit nets only, no Discord voice net, no emergency channel: a bound guild alone is not running on Discord.
        const liveKitOnly = base({ notices: [discordDown], discord: DISCORD_ONLY_LIVEKIT, eam: { pushConfigured: true, route: 'not_set', audience: 'read', unreachable: 0 } });
        expect(stateOf(liveKitOnly)).toEqual({ voice: 'normal', presence: 'normal', moves: 'normal', eam: 'normal', rest: 'normal' });
        // Emergency messages: no bot (nothing ever posts to Discord) keeps its own row; a channel set, gone or unread is PARTLY.
        const eamUnder = (route: EamRoute) => stateOf(base({ notices: [discordDown], discord: DISCORD_ONLY_LIVEKIT, eam: { pushConfigured: true, route, audience: 'read', unreachable: 0 } })).eam;
        expect(eamUnder('no_bot')).toBe('partly');
        expect(words(rowOf(base({ notices: [discordDown], eam: { pushConfigured: true, route: 'no_bot', audience: 'read', unreachable: 0 } }), 'eam')))
            .toBe("Push and in-app are unaffected. Nothing will post to Discord: your bot isn't set up.");
        for (const route of ['set', 'gone', 'unread'] as const) expect(eamUnder(route), route).toBe('partly');
        // Discord voice nets beside live LiveKit nets: PARTLY, ours said live.
        const both = byKey(base({ notices: [discordDown] }));
        expect([both.presence.state, both.moves.state, both.eam.state]).toEqual(['partly', 'partly', 'partly']);
        expect(words(both.presence)).toBe('Discord is down. Everything in MyRSI still works. Our nets are live. Ask on voice instead of trusting the board.');
        expect(words(both.moves)).toBe('Discord is down. Everything in MyRSI still works. Ours still can. The board only offers a move where it works.');
        // Discord nets alone (no LiveKit): the notice takes them whole.
        const discordOnly = stateOf(base({ notices: [discordDown], livekit: { state: 'not_configured' } }));
        expect([discordOnly.presence, discordOnly.moves]).toEqual(['down', 'down']);
        // Our read of the bot failed: we cannot say the org runs on Discord, and the row stays off NORMAL on its own.
        const unread = stateOf(base({ notices: [discordDown], discord: { state: 'unread' } }));
        expect([unread.presence, unread.moves]).toEqual(['partly', 'ask']);
    });

    it('a notice on each carrier: Seeing and Moving whole, first', () => {
        const by = stateOf(base({ notices: [notice('degraded', 'voice'), notice('incident', 'discord')] }));
        expect([by.presence, by.moves]).toEqual(['down', 'down']);
    });

    it('degraded is DEGRADED; an incident wins over a degraded on the same row; platform and database take every row', () => {
        expect(rowOf(base({ notices: [notice('degraded', 'catalogue')] }), 'rest').state).toBe('degraded');
        expect(rowOf(base({ notices: [notice('degraded', 'voice'), notice('incident', 'discord')] }), 'moves').state).toBe('down');
        for (const c of ['platform', 'database'] as const) {
            expect(capabilityStatusOf(base({ notices: [notice('degraded', c)] }), MEMBER).rows.every((r) => r.state === 'degraded'), c).toBe(true);
        }
    });
});

describe('could not check is never NORMAL', () => {
    it('every fact we could not read, alone, leaves its rows off NORMAL', () => {
        const unread: Array<[Partial<CapabilityFacts>, CapabilityKey[]]> = [
            [{ livekit: { state: 'unavailable', lastLiveAt: null } }, ['voice', 'presence', 'moves']],
            [{ discord: { state: 'unread' } }, ['presence', 'moves']],
            [{ eam: { pushConfigured: true, route: 'unread', audience: 'read', unreachable: 1 } }, ['eam']],
            [{ notices: null }, ['rest']],
        ];
        for (const [over, keys] of unread) {
            const s = capabilityStatusOf(base(over), { sender: true, admin: true });
            for (const k of keys) expect(s.rows.find((r) => r.key === k)!.state, `${k} ${JSON.stringify(over)}`).not.toBe('normal');
        }
    });

    it('every frozen row, however reached, carries `since`', () => {
        const cases: Partial<CapabilityFacts>[] = [
            { livekit: { state: 'unavailable', lastLiveAt: AT }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } },
            { livekit: { state: 'unavailable', lastLiveAt: null }, discord: { state: 'unread' } },
            { livekit: { state: 'unavailable', lastLiveAt: AT }, discord: { state: 'read', on: true, seen: false, heartbeatAt: null, nets: 1 } },
            { livekit: { state: 'not_configured' }, discord: { state: 'read', on: true, seen: false, heartbeatAt: null, nets: 1 } },
        ];
        let frozen = 0;
        for (const over of cases) {
            for (const r of capabilityStatusOf(base(over), MEMBER).rows) {
                if (r.state !== 'frozen') continue;
                frozen++;
                expect(r).toHaveProperty('since');
            }
        }
        expect(frozen).toBe(cases.length);
    });
});

describe('the part names', () => {
    it('only to admin:access: absent, not empty, for anyone else', () => {
        for (const r of capabilityStatusOf(base(), { sender: true, admin: false }).rows) expect(r).not.toHaveProperty('parts');
        const admin = capabilityStatusOf(base(), { sender: false, admin: true }).rows;
        expect(admin.find((r) => r.key === 'voice')!.parts).toEqual(['LiveKit']);
        for (const r of capabilityStatusOf(base(), MEMBER).rows) expect(words(r)).not.toMatch(/LiveKit|gateway|VAPID/i);
    });
});

describe('a time from another day says its date', () => {
    const at = '2026-11-21T19:48:00.000Z';
    it('bare on the reader\'s today, with the day and month on another, and the year in another year', () => {
        const today = Date.parse('2026-11-21T22:00:00.000Z');
        expect(capabilityLineWords({ kind: 'presence_discord_lost', at }, 'UTC', today)).toBe('We lost sight of Discord nets at 19:48.');
        expect(capabilityLineWords({ kind: 'presence_discord_lost', at }, 'UTC', today + 3 * 86_400_000)).toBe('We lost sight of Discord nets at 19:48 on 21 Nov.');
        expect(capabilityLineWords({ kind: 'presence_frozen', at }, 'UTC', Date.parse('2027-01-02T10:00:00.000Z'))).toBe('Numbers are from 19:48 on 21 Nov 2026 and will not move.');
        expect(capabilityLineWords({ kind: 'presence_ours_frozen', at }, 'UTC', today + 86_400_000)).toBe('Numbers on our nets are from 19:48 on 21 Nov and will not move.');
        expect(capabilityLineWords({ kind: 'rest_db_down', at }, 'UTC', today + 86_400_000)).toBe('Saving has been unreliable since 19:48 on 21 Nov.');
    });

    it('the day is the reader\'s: past midnight in UTC is still the same day in Sydney', () => {
        const late = '2026-11-20T23:30:00.000Z';
        const now = Date.parse('2026-11-21T00:10:00.000Z');
        expect(capabilityLineWords({ kind: 'presence_discord_lost', at: late }, 'UTC', now)).toBe('We lost sight of Discord nets at 23:30 on 20 Nov.');
        expect(capabilityLineWords({ kind: 'presence_discord_lost', at: late }, 'Australia/Sydney', now)).toBe('We lost sight of Discord nets at 10:30.');
    });

    it('a whole row says it too', () => {
        const r = rowOf(base({ livekit: { state: 'unavailable', lastLiveAt: '2026-11-18T19:48:00.000Z' }, discord: DISCORD_ONLY_LIVEKIT }), 'presence');
        expect(capabilityRowWords(r, 'UTC', NOW)).toBe('Numbers are from 19:48 on 18 Nov and will not move. Ask on voice instead of trusting the board.');
    });
});

describe('the words', () => {
    it('every reachable state has a word, and no sentence is empty', () => {
        const states = new Set<CapabilityState>();
        const variants: Partial<CapabilityFacts>[] = [
            {}, { livekit: { state: 'unavailable', lastLiveAt: AT }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } }, { livekit: { state: 'not_configured' }, discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } },
            { livekit: { state: 'live', complete: false } }, { discord: { state: 'read', on: true, seen: false, heartbeatAt: BEAT, nets: 1 } },
            { notices: [{ kind: 'degraded', component: 'catalogue', title: 'Slow', stillWorks: 'Saving works.', startsAt: AT }] },
            { eam: { pushConfigured: true, route: 'set', audience: 'unread', unreachable: null } },
            { database: { down: true, since: null } },
        ];
        for (const v of variants) {
            for (const r of capabilityStatusOf(base(v), { sender: true, admin: true }).rows) {
                states.add(r.state);
                expect(capabilityRowWords(r, 'UTC').length, `${r.key} ${r.state}`).toBeGreaterThan(0);
            }
        }
        expect([...states].sort()).toEqual([...CAPABILITY_STATES].sort());
    });

    it('one person, many people, nobody', () => {
        expect(capabilityLineWords({ kind: 'eam_unreachable', n: 1 })).toBe('1 person has no push device and is not on a net. The composer will say so.');
        expect(capabilityLineWords({ kind: 'eam_unreachable', n: 0 })).toBe('Everyone has a push device or is on a net.');
    });

    it('Checked: seconds, then minutes; never a future time', () => {
        const at = Date.parse('2026-11-21T09:00:00.000Z');
        expect(checkedWords('2026-11-21T09:00:00.000Z', at + 40_000)).toBe('Checked 40 seconds ago');
        expect(checkedWords('2026-11-21T09:00:00.000Z', at + 125_000)).toBe('Checked 2 minutes ago');
        expect(checkedWords('2026-11-21T09:00:00.000Z', at - 5_000)).toBe('Checked just now');
        expect(checkedWords('nope', at)).toBe('');
    });
});

describe('landing the answer', () => {
    it('takes what the server sends and refuses anything out of shape', () => {
        const s = capabilityStatusOf(base({ livekit: { state: 'unavailable', lastLiveAt: null } }), { sender: true, admin: true });
        expect(landCapabilityStatus(JSON.parse(JSON.stringify(s)))).toEqual(s);
        expect(landCapabilityStatus(null)).toBeNull();
        expect(landCapabilityStatus({ checkedAt: 'x', rows: [{ key: 'voice', state: 'green', lines: [] }] })).toBeNull();
    });
});
