// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { liveKitRoomName } from '../lib/livekitRoomName';

// =============================================================================
// lib/commsNets.ts, the net object's pure half.
//
// A room name never changes, or a live room splits in two. So the room derivations are pinned twice — as
// today's literal strings (lib/radio.ts :153, :181, :197, :658), and by handing every derived name to
// lib/radio.ts's OWN parser: the REAL readLiveKitRooms lists them from a fake LiveKit and roomsOfOrg parses
// each with parseRoomName and keeps only the rooms whose parsed id matches a row of the org
// (tests/fixtures/carrierDb.ts refuses unknown columns). A derived name that parses to any other kind or id is
// dropped, and the test sees it missing.
// =============================================================================

const h = vi.hoisted(() => ({
    rooms: [] as Array<{ name: string; numParticipants: number }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { carrierDb } = await import('./fixtures/carrierDb');
    return {
        supabase: { from: (t: string) => carrierDb.from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

vi.mock('livekit-server-sdk', () => ({
    AccessToken: class {
        addGrant() { /* noop */ }
        async toJwt() { return 'jwt'; }
    },
}));

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/ssrfGuard')>();
    return {
        ...real,
        safeShardFetch: async (url: string, opts: { allowAnyHttpsPort?: boolean }) => {
            real.assertPublicShardUrl(url, { allowAnyHttpsPort: opts.allowAnyHttpsPort });
            if (url.endsWith('/ListRooms')) return { status: 200, body: JSON.stringify({ rooms: h.rooms }) };
            // Every room is empty, so no participant list is ever read.
            throw new Error(`unexpected call ${url}`);
        },
    };
});

import { carrierDb } from './fixtures/carrierDb';
import { readLiveKitRooms, roomsOfOrg } from '../lib/radio';
import {
    COMMS_SCOPES, COMMS_CARRIERS, COMMS_ACCESS_MODES, COMMS_PRESETS, COMMS_PLAN_PROVIDERS,
    isCommsScope, isCommsCarrier, isCommsAccessMode, isCommsPreset,
    CARRIER_WORDS, CARRIER_GRID, SCOPE_WORDS, PRESET_WORDS, COMMS_NET_LIMITS,
    providerToCarrier, floorWords,
    roomForChannel, roomForUnit, roomForRequest, roomForOperation,
    legacyUnitName, legacyRequestName, requestNetName,
    slugFromName, RESERVED_SLUG_PREFIXES, isSafeSlug, isReservedSlug,
    netKeyOf, parseNetKey, netRefOfRecord, roomForRef, type CommsNetRef,
    accessRuleOf, accessRuleKey,
    netsFromCommsPlan,
} from '../lib/commsNets';
import type { CommsPlanEntry, CommsPlanNet } from '../types';

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const OP = '0f3c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b';
const UUID = '9d7e2c1a-4b3f-4e8d-a6c5-1b2c3d4e5f60';

beforeEach(() => {
    carrierDb.reset();
    h.rooms = [];
});

const unique = (xs: readonly unknown[]) => new Set(xs).size === xs.length;

describe('the vocabularies (011\'s CHECK lists)', () => {
    it.each([
        ['COMMS_SCOPES', COMMS_SCOPES],
        ['COMMS_CARRIERS', COMMS_CARRIERS],
        ['COMMS_ACCESS_MODES', COMMS_ACCESS_MODES],
        ['COMMS_PRESETS', COMMS_PRESETS],
        ['COMMS_PLAN_PROVIDERS', COMMS_PLAN_PROVIDERS],
    ] as const)('%s is non-empty and has no repeat', (_name, list) => {
        expect(list.length).toBeGreaterThan(0);
        expect(unique(list)).toBe(true);
        for (const w of list) expect(w).toMatch(/^[a-z][a-z_]*$/);
    });

    it('every carrier has a product name and a grid row, and nothing else does', () => {
        expect(Object.keys(CARRIER_WORDS).sort()).toEqual([...COMMS_CARRIERS].sort());
        expect(Object.keys(CARRIER_GRID).sort()).toEqual([...COMMS_CARRIERS].sort());
        expect(Object.keys(SCOPE_WORDS).sort()).toEqual([...COMMS_SCOPES].sort());
        expect(Object.keys(PRESET_WORDS).sort()).toEqual([...COMMS_PRESETS].sort());
    });

    it('a carrier is named by its product, never "we do", "our carrier" or a bare "voice"', () => {
        expect(CARRIER_WORDS.livekit).toBe('LiveKit');
        expect(CARRIER_WORDS.starcomms).toBe('Star Comms');
        expect(CARRIER_WORDS.discord_voice).toBe('Discord');
        expect(CARRIER_WORDS.teamspeak).toBe('TeamSpeak');
        expect(CARRIER_WORDS.simple_radio).toBe('SimpleRadio');
        expect(CARRIER_WORDS.dcs_srs).toBe('DCS-SRS');
        for (const word of Object.values(CARRIER_WORDS)) {
            expect(word.trim()).not.toBe('');
            expect(word.toLowerCase()).not.toMatch(/we do|our carrier|^voice$/);
        }
    });

    it('the Discord voice cells that need the gateway worker say so; LiveKit needs nothing', () => {
        expect(CARRIER_GRID.discord_voice.needsWorker).toEqual(['seeWhosIn', 'move']);
        expect(CARRIER_GRID.livekit.needsWorker).toEqual([]);
        expect(CARRIER_GRID.teamspeak.row).toBe('elsewhere');
        expect(CARRIER_GRID.teamspeak.seeWhosIn).toBe('never');
    });

    it('the guards accept exactly their list', () => {
        for (const s of COMMS_SCOPES) expect(isCommsScope(s)).toBe(true);
        for (const c of COMMS_CARRIERS) expect(isCommsCarrier(c)).toBe(true);
        for (const m of COMMS_ACCESS_MODES) expect(isCommsAccessMode(m)).toBe(true);
        for (const p of COMMS_PRESETS) expect(isCommsPreset(p)).toBe(true);
        for (const bad of ['', 'LIVEKIT', 'op_radio', 'elsewhere', null, undefined, 3, ['livekit']]) {
            expect(isCommsCarrier(bad)).toBe(false);
        }
        expect(isCommsScope('element')).toBe(false);
        expect(isCommsPreset('roles')).toBe(false);
        expect(isCommsAccessMode('see')).toBe(false);
    });

    it('every comms-plan provider reads as a carrier: op_radio is LiveKit, the rest keep their word', () => {
        for (const p of COMMS_PLAN_PROVIDERS) {
            const c = providerToCarrier(p);
            expect(COMMS_CARRIERS).toContain(c);
            expect(c).toBe(p === 'op_radio' ? 'livekit' : p);
        }
        for (const unknown of [undefined, null, '', 'bogus', 'LIVEKIT', 7]) expect(providerToCarrier(unknown)).toBe('other');
    });

    it('floorWords states a rule for every scope, each its own', () => {
        const words = COMMS_SCOPES.map((scope) => floorWords(scope));
        expect(unique(words)).toBe(true);
        for (const w of words) {
            expect(w.length).toBeGreaterThan(10);
            expect(w.toLowerCase()).not.toMatch(/we do|our carrier/);
        }
    });

    it('on a carrier MyRSI does not gate, floorWords says who decides and claims no rule of MyRSI\'s', () => {
        const expected: Record<string, string> = {
            starcomms: 'Star Comms decides who can join this net, not MyRSI.',
            discord_voice: 'Discord decides who can join, by the channel\'s own permissions, not MyRSI.',
            discord_text: 'Discord decides who can join, by the channel\'s own permissions, not MyRSI.',
            teamspeak: 'TeamSpeak decides who can join this net, not MyRSI.',
            mumble: 'Mumble decides who can join this net, not MyRSI.',
            simple_radio: 'SimpleRadio decides who can join this net, not MyRSI.',
            dcs_srs: 'DCS-SRS decides who can join this net, not MyRSI.',
            in_game: 'Anyone in the game on this frequency can hear it. MyRSI doesn\'t control who tunes in.',
            external: 'Whoever runs it decides who can join, not MyRSI.',
            other: 'Whoever runs it decides who can join, not MyRSI.',
        };
        for (const carrier of COMMS_CARRIERS.filter((c) => c !== 'livekit')) {
            for (const scope of COMMS_SCOPES) {
                const w = floorWords(scope, carrier);
                expect(w).toBe(expected[carrier]);
                expect(w).not.toMatch(/staff permission|Members of this unit|Clients can't|^(In-game|External link|Other|Discord text) decides/);
            }
        }
        expect(floorWords('standing', 'livekit')).toBe(floorWords('standing'));
    });
});

describe('room names are byte-equal to what lib/radio.ts mints today', () => {
    it('the four shapes, as literals', () => {
        expect(roomForChannel('dispatch')).toBe('radio-dispatch');
        expect(roomForUnit(7)).toBe('radio-unit-7');
        expect(roomForRequest('SR-K3F9QZ')).toBe('radio-req-SR-K3F9QZ');
        expect(roomForOperation(OP)).toBe(`op-radio-${OP}`);
    });

    it('lib/radio.ts parses every derived room back to the row it was derived from', async () => {
        const newSlug = slugFromName('Tac 1', ['dispatch']);
        carrierDb.tables.settings = [{ organization_id: ORG, key: 'radioConfig', value: { url: 'wss://lk.example.com', apiKey: 'devkey', apiSecret: 'devsecret' } }];
        carrierDb.tables.radio_channels = [
            { id: 'dispatch', organization_id: ORG, name: 'Dispatch' },
            { id: newSlug, organization_id: ORG, name: 'Tac 1' },
            { id: 'bravo', organization_id: OTHER, name: 'Bravo' },
        ];
        carrierDb.tables.units = [{ id: 7, organization_id: ORG, has_radio_channel: true }];
        carrierDb.tables.service_requests = [{ id: 'SR-K3F9QZ', organization_id: ORG }];
        carrierDb.tables.operations = [{ id: OP, organization_id: ORG, owner_id: 50, clearance_level: 0 }];

        const derived = [
            roomForChannel('dispatch'),
            roomForChannel(newSlug),
            roomForUnit(7),
            roomForRequest('SR-K3F9QZ'),
            roomForOperation(OP),
        ];
        // Decoys: names one character off, and another org's channel. None may be kept.
        const decoys = ['radio-unit-07', 'radio-unit-8', 'radio-req-SR-K3F9Q', 'radio-bravo', `op-radio-${UUID}`, 'radio-units-7'];
        // LiveKit holds each room behind its org's tag; another org's tag, or none, is not this org's room at all.
        h.rooms = [
            ...[...derived, ...decoys].map(name => ({ name: liveKitRoomName(ORG, name), numParticipants: 0 })),
            ...derived.map(name => ({ name: liveKitRoomName(OTHER, name), numParticipants: 0 })),
            ...derived.map(name => ({ name, numParticipants: 0 })),
        ];

        const read = await readLiveKitRooms(ORG);
        if (!read.configured || read.source !== 'live') throw new Error(`expected a live read, got ${JSON.stringify(read)}`);
        expect((await roomsOfOrg(ORG, read.rooms)).map(r => r.name).sort()).toEqual([...derived].sort());
    });
});

describe('the legacy names and the request net\'s name', () => {
    it('a unit keeps its SQD- guess exactly as the dock and console printed it', () => {
        expect(legacyUnitName('2nd Battalion')).toBe('SQD-2ND');
        expect(legacyUnitName('Hq')).toBe('SQD-HQ');
        expect(legacyUnitName('rescue wing')).toBe('SQD-RES');
    });

    it('a request keeps the DOCK\'s OPS- guess (not the console\'s "OPS-SR")', () => {
        expect(legacyRequestName('SR-K3F9QZ')).toBe('OPS-K3F9QZ');
        expect(legacyRequestName('SR-K3F9QZ')).not.toBe('OPS-SR');
    });

    it('a request net is named by its reference alone', () => {
        expect(requestNetName('SR-K3F9QZ')).toBe('Request SR-K3F9QZ');
        expect(requestNetName('SR-K3F9QZ').length).toBeLessThanOrEqual(COMMS_NET_LIMITS.nameMax);
    });
});

const NEW_SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function expectNewSlug(slug: string, taken: readonly string[]): void {
    expect(slug).toMatch(NEW_SLUG_SHAPE);
    expect(slug.length).toBeLessThanOrEqual(COMMS_NET_LIMITS.newSlugMax);
    expect(isReservedSlug(slug)).toBe(false);
    for (const p of RESERVED_SLUG_PREFIXES) expect(slug.startsWith(p)).toBe(false);
    expect(isSafeSlug(slug)).toBe(true);
    expect(taken.map(t => t.toLowerCase())).not.toContain(slug);
}

describe('slugFromName: the server-minted id of a new standing LiveKit net', () => {
    it.each([
        ['Rescue 1', 'rescue-1'],
        ['Café Ops', 'cafe-ops'],
        ['  Tac--1  ', 'tac-1'],
        ['"quoted"\\name', 'quoted-name'],
        ['tab\there\u0007bell', 'tab-here-bell'],
        ['Command/Wing Leads', 'command-wing-leads'],
        ['', 'channel'],
        ['!!!', 'channel'],
        ['\u{1F4E1}', 'channel'],
    ])('%j → %j (unsafe characters dropped)', (name, want) => {
        expect(slugFromName(name, [])).toBe(want);
        expectNewSlug(want, []);
    });

    it.each([
        ['Unit 5', 'ch-unit-5'],
        ['req-SR-K3F9QZ', 'ch-req-sr-k3f9qz'],
        ['NET 1', 'ch-net-1'],
        ['unit', 'ch-unit'],
        ['net', 'ch-net'],
        ['req', 'ch-req'],
    ])('a reserved prefix is impossible: %j → %j', (name, want) => {
        expect(slugFromName(name, [])).toBe(want);
    });

    it('a name that only LOOKS reserved keeps its word', () => {
        expect(slugFromName('Units', [])).toBe('units');
        expect(slugFromName('Request desk', [])).toBe('request-desk');
        expect(slugFromName('Network', [])).toBe('network');
    });

    it('a collision takes -2, -3, …, compared without case', () => {
        expect(slugFromName('Rescue 1', ['rescue-1'])).toBe('rescue-1-2');
        expect(slugFromName('Rescue 1', ['rescue-1', 'rescue-1-2'])).toBe('rescue-1-3');
        expect(slugFromName('Rescue 1', ['Rescue-1'])).toBe('rescue-1-2');
        const taken = ['alpha', ...Array.from({ length: 49 }, (_, i) => `alpha-${i + 2}`)];
        expect(slugFromName('Alpha', taken)).toBe('alpha-51');
        // The escaped stem collides too, and its suffix never re-opens the reserved prefix.
        expect(slugFromName('unit', ['ch-unit'])).toBe('ch-unit-2');
    });

    it('stays within the length, suffix included', () => {
        const long = 'x'.repeat(100);
        expect(slugFromName(long, [])).toBe('x'.repeat(COMMS_NET_LIMITS.newSlugMax));
        const again = slugFromName(long, ['x'.repeat(COMMS_NET_LIMITS.newSlugMax)]);
        expect(again).toBe(`${'x'.repeat(COMMS_NET_LIMITS.newSlugMax - 2)}-2`);
        // A cut that lands on a separator does not leave one dangling.
        expect(slugFromName(`${'a'.repeat(39)} b`, [])).toBe('a'.repeat(39));
    });

    it('every output, over a corpus of names and taken sets, is a new slug nobody holds', () => {
        const names = ['Rescue 1', 'unit', 'Unit 7', 'req', 'net', 'net-1', '', '   ', '"', 'Ω', 'Dispatch', 'x'.repeat(60),
            `${'y'.repeat(38)}-z`, 'tac 1', 'TAC 1', 'Cargo\u0000Hold', 'ch-unit', '---'];
        const takens: string[][] = [
            [],
            ['rescue-1', 'ch-unit', 'ch-unit-2', 'channel', 'dispatch', 'tac-1', 'ch-net', 'ch-req'],
            ['x'.repeat(40), `${'x'.repeat(38)}-2`, `${'y'.repeat(38)}-z`, 'CHANNEL', 'ch-net-1', 'cargo-hold'],
        ];
        for (const name of names) {
            for (const taken of takens) expectNewSlug(slugFromName(name, taken), taken);
        }
    });
});

describe('isSafeSlug mirrors lib/radio.ts SAFE_TEXT_ID_RE and 011\'s slug CHECK', () => {
    it('keeps what an existing channel may already be called', () => {
        for (const ok of ['dispatch', 'Dispatch', 'net-legacy', 'tac 1', 'x'.repeat(200), 'ops.alpha']) expect(isSafeSlug(ok)).toBe(true);
    });

    it('refuses the minter\'s own tags and what a room lookup cannot carry', () => {
        for (const bad of ['unit-5', 'req-SR-1', '', 'a"b', 'a\\b', 'bell\u0007', 'del\u007f', 'x'.repeat(201), null, 5]) {
            expect(isSafeSlug(bad)).toBe(false);
        }
    });
});

describe('netKeyOf / parseNetKey', () => {
    const refs: CommsNetRef[] = [
        { kind: 'channel', slug: 'dispatch' },
        { kind: 'channel', slug: 'Tac 1' },
        { kind: 'unit', unitId: 7 },
        { kind: 'unit', unitId: 2_147_483_647 },
        { kind: 'net', id: UUID },
    ];

    it.each(refs)('round-trips %j', (ref) => {
        const key = netKeyOf(ref);
        expect(parseNetKey(key)).toEqual(ref);
        expect(netKeyOf(parseNetKey(key) as CommsNetRef)).toBe(key);
    });

    it('prints the three documented shapes', () => {
        expect(netKeyOf({ kind: 'channel', slug: 'dispatch' })).toBe('channel:dispatch');
        expect(netKeyOf({ kind: 'unit', unitId: 7 })).toBe('unit:7');
        expect(netKeyOf({ kind: 'net', id: UUID.toUpperCase() })).toBe(`net:${UUID}`);
        expect(parseNetKey(`net:${UUID.toUpperCase()}`)).toEqual({ kind: 'net', id: UUID });
    });

    it.each([
        'channel:', 'channel:unit-5', 'channel:req-SR-1', 'channel:a"b', 'unit:', 'unit:0', 'unit:07', 'unit:-1',
        'unit:1.5', 'unit:2147483648', 'unit:99999999999', 'net:', 'net:not-a-uuid', `net:${UUID}x`, 'plan:x:1',
        'dispatch', '', `channel:${'x'.repeat(250)}`,
    ])('refuses %j', (key) => {
        expect(parseNetKey(key)).toBeNull();
    });

    it('refuses what is not a string', () => {
        for (const v of [null, undefined, 7, { kind: 'unit', unitId: 7 }, ['unit:7']]) expect(parseNetKey(v)).toBeNull();
    });

    it('a stored net keeps the key its legacy store gives it, and joins the same room', () => {
        const base = { id: UUID, channelSlug: null, unitId: null };
        expect(netRefOfRecord({ ...base, scope: 'standing', carrier: 'livekit', channelSlug: 'dispatch' })).toEqual({ kind: 'channel', slug: 'dispatch' });
        expect(netRefOfRecord({ ...base, scope: 'unit', carrier: 'livekit', unitId: 7 })).toEqual({ kind: 'unit', unitId: 7 });
        expect(netRefOfRecord({ ...base, scope: 'standing', carrier: 'teamspeak' })).toEqual({ kind: 'net', id: UUID });
        expect(netRefOfRecord({ ...base, scope: 'request', carrier: 'livekit' })).toEqual({ kind: 'net', id: UUID });
        expect(roomForRef({ kind: 'channel', slug: 'dispatch' })).toBe('radio-dispatch');
        expect(roomForRef({ kind: 'unit', unitId: 7 })).toBe('radio-unit-7');
        expect(roomForRef({ kind: 'net', id: UUID })).toBeNull();
    });
});

describe('accessRuleOf: a rule rebuilt to 011\'s shape', () => {
    it('keeps each preset with exactly its own field', () => {
        expect(accessRuleOf({ preset: 'everyone' })).toEqual({ preset: 'everyone' });
        expect(accessRuleOf({ preset: 'on_duty', unitId: null })).toEqual({ preset: 'on_duty' });
        expect(accessRuleOf({ preset: 'unit', unitId: 7 })).toEqual({ preset: 'unit', unitId: 7 });
        expect(accessRuleOf({ preset: 'permission', permission: 'operations:view' })).toEqual({ preset: 'permission', permission: 'operations:view' });
        expect(accessRuleOf({ preset: 'role', roleId: 3 })).toEqual({ preset: 'role', roleId: 3 });
    });

    it.each([
        null, 'everyone', [], {}, { preset: 'roles', roleId: 3 }, { preset: 'everyone', unitId: 7 },
        { preset: 'unit' }, { preset: 'unit', unitId: 0 }, { preset: 'unit', unitId: '7' }, { preset: 'unit', unitId: 7, roleId: 3 },
        { preset: 'permission', permission: 'Operations:View' }, { preset: 'permission', permission: 'operations' },
        { preset: 'permission', permission: `a:${'b'.repeat(64)}` }, { preset: 'role', roleId: 2_147_483_648 },
    ])('refuses %j', (v) => {
        expect(accessRuleOf(v)).toBeNull();
    });

    it('a rule\'s key is its identity \'s unique', () => {
        const keys = [
            { preset: 'everyone' as const }, { preset: 'on_duty' as const }, { preset: 'unit' as const, unitId: 7 },
            { preset: 'unit' as const, unitId: 8 }, { preset: 'permission' as const, permission: 'hr:view' }, { preset: 'role' as const, roleId: 7 },
        ].map(accessRuleKey);
        expect(unique(keys)).toBe(true);
        expect(accessRuleKey({ preset: 'unit', unitId: 7 })).toBe(accessRuleKey({ preset: 'unit', unitId: 7 }));
    });
});

describe('netsFromCommsPlan: an operation\'s comms plan read as nets', () => {
    const discord: CommsPlanEntry = { id: 'e1', provider: 'discord_voice', purpose: 'Wing leads', discordChannelId: '123456789012345678' };
    const radioA: CommsPlanEntry = { id: 'e2', provider: 'op_radio', purpose: 'Command net', notes: 'keep it short' };
    const teamspeak: CommsPlanEntry = { id: 'e3', provider: 'teamspeak', purpose: 'Overflow', label: 'Ops Room', address: 'ts.example.org', port: 9987 };
    const radioB: CommsPlanEntry = { id: 'e4', provider: 'op_radio', purpose: 'Second radio line' };
    const srs: CommsPlanEntry = { id: 'e5', provider: 'simple_radio', address: 'srs.example.org', port: 5002, frequency: '251.0', callsign: 'DUSTOFF' };
    const v1: CommsPlanEntry = { channel: 'Guard', frequency: '243.0', callsign: 'MAGIC', notes: 'from before April' };
    const dcs: CommsPlanEntry = { id: 'e6', provider: 'dcs_srs', purpose: 'Tanker', frequency: '122.8' };
    const external: CommsPlanEntry = { id: 'e7', provider: 'external', purpose: 'Briefing', url: 'https://example.org/brief' };
    const other: CommsPlanEntry = { id: 'e8', provider: 'other', label: 'Flares on the pad', notes: 'green = go' };
    const discordText: CommsPlanEntry = { id: 'e9', provider: 'discord_text', discordChannelId: '223456789012345678' };
    const mumble: CommsPlanEntry = { id: 'e10', provider: 'mumble', purpose: 'Backup', address: 'mumble.example.org', port: '64738' as unknown as number };
    const plan: CommsPlanEntry[] = [discord, radioA, teamspeak, radioB, srs, v1, dcs, external, other, discordText, mumble];

    const FIELDS = ['purpose', 'label', 'channel', 'frequency', 'callsign', 'address', 'url', 'discordChannelId', 'notes'] as const;

    it('one net per line, in plan order, with every op_radio line collapsed into the op\'s one room', () => {
        const nets = netsFromCommsPlan({ id: OP, commsPlan: plan });
        expect(nets.map(n => n.carrier)).toEqual([
            'discord_voice', 'livekit', 'teamspeak', 'simple_radio', 'other', 'dcs_srs', 'external', 'other', 'discord_text', 'mumble',
        ]);
        const radio = nets[1];
        expect(radio.room).toBe(roomForOperation(OP));
        expect(radio.provider).toBe('op_radio');
        expect(radio.lines).toEqual([radioA, radioB]);
        expect(radio.lines[0]).toBe(radioA);
        expect(radio.lines[1]).toBe(radioB);
        expect(radio.name).toBe('Command net');
        expect(radio.notes).toBe('keep it short');
        expect(nets.filter(n => n.carrier === 'livekit')).toHaveLength(1);
        for (const n of nets) {
            expect(n.scope).toBe('operation');
            expect(n.operationId).toBe(OP);
            if (n !== radio) expect(n.room).toBeNull();
        }
    });

    it('every field of every line survives: verbatim in `lines`, and read onto the net', () => {
        const nets = netsFromCommsPlan({ id: OP, commsPlan: plan });
        const carried = nets.flatMap(n => n.lines);
        expect(carried).toHaveLength(plan.length);
        for (const entry of plan) expect(carried).toContain(entry);
        for (const net of nets) {
            const first = net.lines[0];
            for (const f of FIELDS) {
                const v = first[f];
                expect(net[f as keyof CommsPlanNet]).toBe(typeof v === 'string' && v.trim() !== '' ? v : null);
            }
            expect(net.carrier).toBe(providerToCarrier(first.provider));
        }
        const ts = nets.find(n => n.carrier === 'teamspeak');
        expect(ts?.port).toBe(9987);
        expect(ts?.label).toBe('Ops Room');
        expect(nets.find(n => n.carrier === 'mumble')?.port).toBe(64738);
        expect(nets.find(n => n.carrier === 'simple_radio')?.callsign).toBe('DUSTOFF');
    });

    it('a v1 line (no provider) reads as Other, named by its channel', () => {
        const net = netsFromCommsPlan({ id: OP, commsPlan: [v1] })[0];
        expect(net.provider).toBeNull();
        expect(net.carrier).toBe('other');
        expect(net.name).toBe('Guard');
        expect(net.frequency).toBe('243.0');
        expect(net.callsign).toBe('MAGIC');
        expect(net.notes).toBe('from before April');
    });

    it('a net with no title is named by its carrier\'s product', () => {
        const net = netsFromCommsPlan({ id: OP, commsPlan: [discordText] })[0];
        expect(net.name).toBe(CARRIER_WORDS.discord_text);
    });

    it('a plan with no op_radio line has no LiveKit net', () => {
        const nets = netsFromCommsPlan({ id: OP, commsPlan: [discord, teamspeak] });
        expect(nets.some(n => n.carrier === 'livekit')).toBe(false);
    });

    it('an empty, missing or junk plan yields nothing it cannot read', () => {
        expect(netsFromCommsPlan({ id: OP, commsPlan: [] })).toEqual([]);
        expect(netsFromCommsPlan({ id: OP, commsPlan: null })).toEqual([]);
        expect(netsFromCommsPlan({ id: OP })).toEqual([]);
        const junk = [null, 'x', 3, ['a'], { provider: 'bogus', purpose: 'Odd', port: 'abc' }] as unknown as CommsPlanEntry[];
        const nets = netsFromCommsPlan({ id: OP, commsPlan: junk });
        expect(nets).toHaveLength(1);
        expect(nets[0].carrier).toBe('other');
        expect(nets[0].provider).toBeNull();
        expect(nets[0].port).toBeNull();
        expect(nets[0].name).toBe('Odd');
    });
});
