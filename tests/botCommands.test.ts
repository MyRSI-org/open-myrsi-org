// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BOT_APP, BOT_GUILD, BOT_MEMBER_DISCORD, BOT_ORG, BOT_TOKEN, botTestKey, commandBody, signedBody } from './helpers/discordInteraction';

// =============================================================================
// The commands: the real lib/commsBot/commands.ts driven through the real route handler with a real signature, so what is asserted is the reply a member reads and the
// ephemeral answer Discord got. What sits behind a command is a stand-in: the caller is tests/botIdentity.test.ts's, the dispatcher tests/dispatchAsMemberParity.test.ts's
// and the read gates tests/subsetGateParity.test.ts's. So: which read and which action each command asks for, and what it says back.
//
// Mutation-proved (mutate3.mjs in the lane's report folder): the /nets fork always the board; a count from nothing; the /dispatch catch answering "0 open"; the Claim button with no
// request:accept check; the caution check on the row and at the press dropped; the custom_id shape check dropped; /move's door moved below the target read; the lookup-miss words differing from
// a refused target's; escaping dropped; the limiter and the throttle dropped; the audit record dropped or holding the Discord id; autocomplete's door dropped.
// =============================================================================

const h = vi.hoisted(() => ({
    viewerPerms: [] as string[],
    dispatched: [] as Array<{ action: string; payload: Record<string, unknown> }>,
    answers: {} as Record<string, { status: number; body: unknown }>,
    readable: [] as string[],
    refusal: null as null | { status: number; body: Record<string, unknown> },
    throttleOk: true,
    voiceNets: null as null | Record<string, unknown>[],
    voiceThrows: false,
    sight: 'seen' as 'seen' | 'unseen' | 'throws',
    queue: null as null | { requests: unknown[]; counts: unknown; _meta: { cap: number; saturated: boolean } },
    queueThrows: false,
    queueViewers: [] as unknown[],
    duty: { mode: 'shifts', onDutyCount: 5 } as Record<string, unknown>,
    led: [] as number[],
    ledThrows: false,
    finderCalls: [] as string[],
    target: null as null | Record<string, unknown>,
    netName: 'Rescue 1' as string | null,
    capabilities: ['Medic', 'Pilot', 'Security'] as string[] | 'throws',
    tenantUrl: 'https://lyra.myrsi.org' as string | null,
    tenantReads: 0,
    verdict: undefined as unknown,
    client: { clientId: 9, handle: 'someone' } as unknown,
    holds: false as boolean | 'throws',
    holdAsks: [] as unknown[][],
    audits: [] as any[],
    patches: [] as any[],
}));

const KEY = botTestKey();
const link = { enabled: true, applicationId: BOT_APP, publicKey: KEY.publicKey, guildId: BOT_GUILD };

vi.mock('../lib/commsBot/link', () => ({ readInteractionLink: async () => link, forgetInteractionLink: () => undefined }));
// The door's stored claim (065) holds its own suite (tests/botInteractionClaims.test.ts): here every fresh id is a first claim.
vi.mock('../lib/commsBot/claims', () => ({ claimInteraction: async () => 'first' }));
vi.mock('../lib/commsBot/identity', () => ({
    resolveBotCaller: async () => {
        const member = { id: 5, name: 'Halloran', organizationId: BOT_ORG, permissions: h.viewerPerms };
        return { ok: true, ctx: { type: 'TENANT', organizationId: BOT_ORG }, member, viewer: member };
    },
}));
vi.mock('../api/services', () => ({
    dispatchBotAction: async ({ action, payload }: { action: string; payload: Record<string, unknown> }) => {
        h.dispatched.push({ action, payload });
        return h.answers[action] ?? { status: 200, body: { success: true, data: null } };
    },
    perUserActionLimiter: { check: () => ({ ok: h.throttleOk, retryAfter: 0 }) },
}));
vi.mock('../api/query', () => ({
    assertSubsetReadable: async (_ctx: unknown, _viewer: unknown, subset: string) => {
        h.readable.push(subset);
        return h.refusal;
    },
}));
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/audit')>()),
    securityAudit: (r: unknown) => { h.audits.push(r); },
}));
vi.mock('../lib/db/requestCaution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requestCaution')>()),
    readRequestClient: async () => h.client,
    readRiskVerdict: async () => h.verdict,
}));
vi.mock('../lib/db/commsDiscord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/commsDiscord')>()),
    readDiscordSight: async () => {
        if (h.sight === 'throws') throw new Error('down');
        return { on: true, seen: h.sight === 'seen', guildId: '900000000000000001', keepOpChannels: false };
    },
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    lastKnownMaintenanceSettings: () => ({}),
    listVoiceNets: async () => {
        if (h.voiceThrows) throw new Error('down');
        return { nets: h.voiceNets ?? [], startRoom: null, leadsUnitIds: [] };
    },
    getRequestsState: async (_org: string, viewer: unknown) => {
        h.queueViewers.push(viewer);
        if (h.queueThrows) throw new Error('down');
        return h.queue;
    },
    getDutyReading: async () => h.duty,
    memberHoldsOpenRequest: async (...args: unknown[]) => {
        h.holdAsks.push(args);
        if (h.holds === 'throws') throw new Error('down');
        return h.holds;
    },
    dutyCapabilityWords: async () => {
        if (h.capabilities === 'throws') throw new Error('Capabilities could not be read.');
        return h.capabilities;
    },
    ledUnitIds: async () => {
        if (h.ledThrows) throw new Error('down');
        return h.led;
    },
    // 065: the target is the ONE live row; a lookup that could answer the newest of two is recorded as such, and reads red.
    findUserByDiscordId: async (id: string, _org: string, _deleted?: boolean, opts?: { oneLiveRow?: boolean }) => {
        h.finderCalls.push(opts?.oneLiveRow === true ? id : `${id} (not one live row)`);
        return h.target;
    },
    netNameOfRoom: async () => {
        if (h.netName === null) throw new Error('down');
        return h.netName;
    },
    getOrgTenantUrl: async () => {
        h.tenantReads += 1;
        if (h.tenantUrl === null) throw new Error('down');
        return h.tenantUrl;
    },
}));

const { default: handler, _resetInteractionRoute } = await import('../api/discordInteractions');
const { botCommandLimiter, botAutocompleteLimiter } = await import('../lib/authRateLimit');
const { BOT_REFUSAL, BOT_TOO_FAST, BOT_QUEUE_UNREAD, BOT_NETS_UNREAD, BOT_NEEDS_REASON, BOT_SOMETHING_WRONG } = await import('../lib/commsBot/words');
const { MOVE_REFUSED_WORDS } = await import('../lib/radio');
const { roomForOperation } = await import('../lib/commsNets');
const { canOpenView } = await import('../lib/viewGates');
const { permissionSatisfied } = await import('../lib/permissionImplications');

const TARGET_DISCORD = '300000000000000099';
const row = (over: Record<string, unknown> = {}) => ({
    id: 'SR-K3F9QZ', serviceType: 'Medical', location: 'Yela', status: 'Submitted', assignedMembers: [], createdAt: new Date(Date.now() - 6 * 60_000).toISOString(), ...over,
});
const net = (over: Record<string, unknown> = {}) => ({ key: 'k', carrier: 'livekit', room: 'radio-command', name: 'Command', url: null, discordChannelId: null, ...over });
const queueOf = (requests: unknown[], saturated = false) => ({ requests, counts: {}, _meta: { cap: 200, saturated } });

async function post(body: Record<string, unknown>): Promise<any> {
    const s = signedBody(KEY, JSON.stringify(body));
    const res: any = { statusCode: 0, status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; } };
    await handler({ params: { orgId: BOT_ORG }, headers: { ...s.headers }, body: s.raw, socket: {} } as never, res);
    return res;
}

/** A slash command, and the finish it PATCHed. */
async function slash(name: string, options?: Array<{ name: string; value: unknown; focused?: boolean }>) {
    h.patches = [];
    const res = await post(commandBody({ data: { name, ...(options ? { options } : {}) } }));
    expect(res.body, 'answered deferred and ephemeral, before any gate').toEqual({ type: 5, data: { flags: 64 } });
    await vi.waitFor(() => expect(h.patches.length).toBe(1));
    return h.patches[0];
}

async function press(customId: string) {
    h.patches = [];
    const res = await post(commandBody({ type: 3, data: { custom_id: customId } }));
    expect(res.body, 'a Claim updates the private list it sits on').toEqual({ type: 6 });
    await vi.waitFor(() => expect(h.patches.length).toBe(1));
    return h.patches[0];
}

async function choices(name: string, options: Array<{ name: string; value: unknown; focused?: boolean }>) {
    const res = await post(commandBody({ type: 4, data: { name, options } }));
    expect(res.body.type).toBe(8);
    return res.body.data.choices as Array<{ name: string; value: string }>;
}

const dispatchedActions = () => h.dispatched.map((d) => d.action);
const claimButtons = (reply: any) => (reply.components ?? []).flatMap((r: any) => r.components).filter((c: any) => String(c.custom_id ?? '').startsWith('claim:'));

beforeEach(() => {
    _resetInteractionRoute();
    h.viewerPerms = ['user:toggle_duty'];
    h.dispatched = [];
    h.answers = {};
    h.readable = [];
    h.refusal = null;
    h.throttleOk = true;
    h.voiceNets = [];
    h.voiceThrows = false;
    h.sight = 'seen';
    h.queue = queueOf([]);
    h.queueThrows = false;
    h.queueViewers = [];
    h.duty = { mode: 'shifts', onDutyCount: 5 };
    h.led = [];
    h.ledThrows = false;
    h.finderCalls = [];
    h.target = { id: 77, name: 'Chen', organizationId: BOT_ORG, departedAt: null };
    h.netName = 'Rescue 1';
    h.capabilities = ['Medic', 'Pilot', 'Security'];
    h.tenantUrl = 'https://lyra.myrsi.org';
    h.verdict = undefined;
    h.client = { clientId: 9, handle: 'someone' };
    h.holds = false;
    h.holdAsks = [];
    h.audits = [];
    h.patches = [];
    (botCommandLimiter as unknown as { prune(n: number): number }).prune(Number.MAX_SAFE_INTEGER);
    (botAutocompleteLimiter as unknown as { prune(n: number): number }).prune(Number.MAX_SAFE_INTEGER);
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        if (String(url).includes('/webhooks/')) h.patches.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 200 });
    });
});

describe('every reply', () => {
    it('carries empty allowed_mentions, whichever command and whichever answer', async () => {
        h.viewerPerms = ['user:toggle_duty', 'request:accept', 'request:dispatch', 'comms:manage'];
        h.answers['duty:start'] = { status: 403, body: { message: 'Insufficient permissions' } };
        for (const name of ['onduty', 'offduty', 'nets', 'dispatch', 'move']) {
            const reply = await slash(name);
            expect(reply.allowed_mentions, name).toEqual({ parse: [] });
        }
    });

    it('a name outside the five is the one sentence and runs nothing', async () => {
        const reply = await slash('emergency');
        expect(reply.content).toBe(BOT_REFUSAL);
        expect(h.dispatched).toEqual([]);
    });

    it('one audit record for each command: its name and outcome, never a Discord id', async () => {
        await slash('offduty');
        const records = h.audits.filter((a) => a.event === 'comms.bot.command');
        expect(records).toEqual([{ event: 'comms.bot.command', outcome: 'allowed', actorUserId: 5, organizationId: BOT_ORG, action: 'offduty' }]);
        expect(JSON.stringify(h.audits)).not.toContain(BOT_MEMBER_DISCORD);
    });

    it('a refusal is audited as denied', async () => {
        h.answers['duty:end'] = { status: 403, body: { message: 'Insufficient permissions' } };
        const reply = await slash('offduty');
        expect(reply.content).toBe(BOT_REFUSAL);
        expect(h.audits.filter((a) => a.event === 'comms.bot.command').map((a) => a.outcome)).toEqual(['denied']);
    });

    it('a thrown handler reads something went wrong, and is audited as failed', async () => {
        h.ledThrows = true;
        const reply = await slash('move', [{ name: 'member', value: TARGET_DISCORD }, { name: 'net', value: 'radio-command' }]);
        expect(reply.content).toBe(BOT_SOMETHING_WRONG);
        expect(h.audits.filter((a) => a.event === 'comms.bot.command').map((a) => a.outcome)).toEqual(['failed']);
    });

    it('10 a minute: the eleventh runs nothing and says so', async () => {
        for (let i = 0; i < 10; i++) await slash('offduty');
        expect(h.dispatched.length).toBe(10);
        const reply = await slash('offduty');
        expect(reply.content).toBe(BOT_TOO_FAST);
        expect(h.dispatched.length).toBe(10);
        expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'rate_limited', action: 'offduty' });
    });

    it('a command that only reads spends the dispatcher\'s per-member bucket', async () => {
        h.throttleOk = false;
        expect((await slash('dispatch')).content).toBe(BOT_TOO_FAST);
        expect((await slash('nets')).content).toBe(BOT_TOO_FAST);
        expect(h.queueViewers).toEqual([]);
        expect(h.readable).toEqual([]);
    });
});

describe('/onduty and /offduty', () => {
    const until = new Date('2026-11-06T23:40:00.000Z');
    const shift = (capability: string | null = 'Medic') => ({ status: 200, body: { success: true, data: { ends_at: until.toISOString(), capability } } });

    it('names the role and the end in Discord\'s own clock, and counts the others', async () => {
        h.answers['duty:start'] = shift();
        const reply = await slash('onduty', [{ name: 'role', value: 'medic' }]);
        expect(h.dispatched).toEqual([{ action: 'duty:start', payload: { capability: 'medic' } }]);
        expect(reply.content).toBe(`On duty as Medic until <t:${Math.floor(until.getTime() / 1000)}:t>. 4 others on duty.`);
    });

    it('no role: a plain on, and no capability sent', async () => {
        h.answers['duty:start'] = shift(null);
        h.duty = { mode: 'shifts', onDutyCount: 2 };
        const reply = await slash('onduty');
        expect(h.dispatched[0].payload).toEqual({});
        expect(reply.content).toBe(`On duty until <t:${Math.floor(until.getTime() / 1000)}:t>. 1 other on duty.`);
    });

    it('a count it could not read says nothing, never zero', async () => {
        h.answers['duty:start'] = shift();
        h.duty = { mode: 'availability', onDutyCount: 0, unknown: true };
        const reply = await slash('onduty');
        expect(reply.content).not.toMatch(/on duty\.$/i);
        expect(reply.content).not.toMatch(/nobody|0 other/i);
    });

    it('alone on duty reads as that, on a true reading', async () => {
        h.answers['duty:start'] = shift();
        h.duty = { mode: 'shifts', onDutyCount: 1 };
        expect((await slash('onduty')).content).toContain('Nobody else on duty.');
    });

    it('the app\'s refusal is the reply', async () => {
        h.answers['duty:start'] = { status: 500, body: { success: false, message: 'This org does not run shifts.' } };
        expect((await slash('onduty')).content).toBe('This org does not run shifts.');
    });

    it('a role\'s words cannot restyle the reply', async () => {
        h.answers['duty:start'] = shift('**Medic** [x](http://a)');
        expect((await slash('onduty')).content).toContain('as \\*\\*Medic\\*\\* \\[x\\](http://a) until');
    });

    it('/offduty: off, or wasn\'t on', async () => {
        h.answers['duty:end'] = { status: 200, body: { success: true, data: true } };
        expect((await slash('offduty')).content).toBe('Off duty.');
        h.answers['duty:end'] = { status: 200, body: { success: true, data: false } };
        expect((await slash('offduty')).content).toBe("You weren't on duty.");
    });

    it('autocomplete offers the org\'s own words, narrowed by what is typed', async () => {
        expect(await choices('onduty', [{ name: 'role', value: 'me', focused: true }])).toEqual([{ name: 'Medic', value: 'Medic' }]);
        expect((await choices('onduty', [{ name: 'role', value: '', focused: true }])).length).toBe(3);
    });

    it('autocomplete over a capability read that failed offers nothing, never a partial list (sweep-eam-duty )', async () => {
        h.capabilities = 'throws';
        expect(await choices('onduty', [{ name: 'role', value: '', focused: true }])).toEqual([]);
    });
});

describe('/nets', () => {
    const OCCUPIED = {
        scope: 'all',
        netsMeta: { cap: 200, returned: 2, saturated: false, oldestIncludedAt: null },
        nets: [net(), net({ key: 'r', room: 'radio-rescue', name: 'Rescue 1' })],
        livekit: { configured: true, source: 'live', asOf: 'x', activeChannels: [{ roomName: 'radio-command', participantCount: 3, participants: [], participantNames: ['Secret Person'], participantsComplete: true }] },
    };
    const board = (read: unknown) => ({ status: 200, body: { success: true, data: read } });

    it('without request:dispatch: the nets they can hear, no occupant, no count, no board', async () => {
        h.voiceNets = [net(), net({ key: 'd', carrier: 'discord_voice', room: null, name: 'Hangar Bay', discordChannelId: '500000000000000005' })];
        const reply = await slash('nets');
        expect(h.dispatched).toEqual([]);
        expect(h.readable).toEqual(['voice_nets']);
        expect(reply.content).toBe('Command (LiveKit)\nHangar Bay (Discord) <#500000000000000005>');
        expect(reply.content).not.toMatch(/\d+ on/);
    });

    it('with request:dispatch: the board through the dispatcher, with its reading\'s counts', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.answers['comms:board'] = board(OCCUPIED);
        const reply = await slash('nets');
        expect(dispatchedActions()).toEqual(['comms:board']);
        expect(reply.content).toBe('Command (LiveKit): 3 on\nRescue 1 (LiveKit): 0 on');
        expect(reply.content).not.toContain('Secret Person');
    });

    // A room open on LiveKit whose list was not read and that LiveKit gave no count for is not counted, never 0.
    it('an open room not read and given no count says it could not be counted; one LiveKit counted keeps its count', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.answers['comms:board'] = board({
            ...OCCUPIED,
            livekit: {
                configured: true, source: 'live', asOf: 'x', activeChannels: [
                    { roomName: 'radio-command', participantCount: 0, participants: [], participantNames: [], participantsComplete: false },
                    { roomName: 'radio-rescue', participantCount: 4, participants: [], participantNames: [], participantsComplete: false },
                ],
            },
        });
        expect((await slash('nets')).content).toBe("Command (LiveKit): couldn't be counted\nRescue 1 (LiveKit): 4 on");
    });

    it('LiveKit unavailable: says so, and draws no zero', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.answers['comms:board'] = board({ ...OCCUPIED, livekit: { configured: true, source: 'unavailable', checkedAt: 'x', reason: 'unreachable' } });
        const reply = await slash('nets');
        expect(reply.content).toContain("LiveKit isn't reporting right now");
        expect(reply.content).not.toMatch(/\d+ on/);
    });

    it('a dispatcher the gate refuses reads the refusal, and no other list', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.answers['comms:board'] = { status: 403, body: { message: 'Insufficient permissions' } };
        const reply = await slash('nets');
        expect(reply.content).toBe(BOT_REFUSAL);
        expect(h.readable).toEqual([]);
    });

    it('a failed read says so, never an empty list', async () => {
        h.voiceThrows = true;
        expect((await slash('nets')).content).toBe(BOT_NETS_UNREAD);
    });

    it('a read that came back empty says that', async () => {
        expect((await slash('nets')).content).toBe('No nets you can hear.');
    });

    it('five lines, then how many more', async () => {
        h.voiceNets = Array.from({ length: 8 }, (_, i) => net({ key: `n${i}`, room: `radio-n${i}`, name: `Net ${i}` }));
        const lines = (await slash('nets')).content.split('\n');
        expect(lines.length).toBe(6);
        expect(lines[5]).toBe('And 3 more in MyRSI.');
    });

    it('a board the read cut says there is more, without a number it cannot vouch for', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.answers['comms:board'] = board({ ...OCCUPIED, netsMeta: { cap: 200, returned: 2, saturated: true, oldestIncludedAt: null } });
        expect((await slash('nets')).content).toContain('And more in MyRSI.');
    });

    it('a name cannot restyle the reply, and a stored id that is not a channel is not drawn as one', async () => {
        h.voiceNets = [net({ name: '`*loud*`' }), net({ key: 'd', carrier: 'discord_voice', room: null, name: 'Bad', discordChannelId: '@everyone' })];
        const { content } = await slash('nets');
        expect(content).toContain('\\`\\*loud\\*\\`');
        expect(content).not.toContain('<#');
    });

    it('a link long enough to lose the reply is not drawn', async () => {
        h.voiceNets = [net({ key: 't', carrier: 'teamspeak', room: null, name: 'Long', url: `https://ts.example.org/${'a'.repeat(400)}` })];
        const { content } = await slash('nets');
        expect(content).toBe('Long (TeamSpeak)');
    });

    it('another carrier\'s link is drawn only if it is a safe one', async () => {
        h.voiceNets = [net({ key: 't', carrier: 'teamspeak', room: null, name: 'TS', url: 'https://ts.example.org/join' }), net({ key: 'x', carrier: 'teamspeak', room: null, name: 'Evil', url: 'javascript:alert(1)' })];
        const { content } = await slash('nets');
        expect(content).toContain('TS (TeamSpeak) <https://ts.example.org/join>');
        expect(content).not.toContain('javascript');
    });
});

describe('/dispatch', () => {
    it('reads the viewer\'s own row scope, through the read gates', async () => {
        await slash('dispatch');
        expect(h.readable).toEqual(['requests']);
        expect((h.queueViewers[0] as { id: number }).id).toBe(5);
    });

    it('a failed read says so, and no zero', async () => {
        h.queueThrows = true;
        const reply = await slash('dispatch');
        expect(reply.content).toBe(BOT_QUEUE_UNREAD);
        expect(reply.content).not.toMatch(/\b0\b/);
        expect(reply.components).toEqual([]);
    });

    it('the read gates refuse: the reply is the refusal and nothing is read', async () => {
        h.refusal = { status: 403, body: { message: 'Insufficient permissions' } };
        expect((await slash('dispatch')).content).toBe(BOT_REFUSAL);
        expect(h.queueViewers).toEqual([]);
    });

    it('a true empty read says nothing is open', async () => {
        expect((await slash('dispatch')).content).toBe('Nothing open.');
    });

    it('a window the read cut never says nothing is open, and says at least', async () => {
        h.queue = queueOf([], true);
        expect((await slash('dispatch')).content).toBe('Nothing open in the newest 200.');
        h.queue = queueOf([row()], true);
        expect((await slash('dispatch')).content).toContain('At least 1 open.');
    });

    it('only what can still be claimed, newest as the read gives them, five rows and how many more', async () => {
        h.queue = queueOf([
            ...Array.from({ length: 7 }, (_, i) => row({ id: `SR-OPEN${i}` })),
            row({ id: 'SR-TAKEN', assignedMembers: [{ id: 1 }] }),
            row({ id: 'SR-LED', leadResponderId: 4 }),
            row({ id: 'SR-MOVING', status: 'In-Progress' }),
            row({ id: 'SR-DONE', status: 'Success' }),
        ]);
        const { content } = await slash('dispatch');
        expect(content.split('\n')[0]).toBe('7 open.');
        expect(content).toContain('#SR-OPEN0');
        expect(content).toContain('And 2 more in MyRSI.');
        for (const gone of ['SR-TAKEN', 'SR-LED', 'SR-MOVING', 'SR-DONE', 'SR-OPEN5']) expect(content, gone).not.toContain(gone);
    });

    it('a row reads service, place and age', async () => {
        h.queue = queueOf([row()]);
        expect((await slash('dispatch')).content).toBe('1 open.\n#SR-K3F9QZ Medical, Yela, 6 min.');
    });

    it('no Claim without request:accept, whatever else is drawn', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.queue = queueOf([row()]);
        const reply = await slash('dispatch');
        expect(claimButtons(reply)).toEqual([]);
        expect(reply.components.flatMap((r: any) => r.components)).toEqual([{ type: 2, style: 5, label: 'Open Dispatch', url: 'https://lyra.myrsi.org/?view=dispatch' }]);
    });

    // The app's own gate decides what the link may offer: the bot is not to send someone to "That page could not be opened".
    for (const perms of [['request:accept'], ['request:view'], ['user:toggle_duty'], ['request:dispatch'], ['request:dispatch', 'request:accept']]) {
        it(`Open Dispatch is drawn only where the app opens that view (${perms.join(', ')})`, async () => {
            h.viewerPerms = perms;
            h.queue = queueOf([row()]);
            const opens = canOpenView('dispatch', { hasPermission: (p: string) => permissionSatisfied(perms, p), features: {} } as unknown as Parameters<typeof canOpenView>[1]);
            const links = (await slash('dispatch')).components.flatMap((r: any) => r.components).filter((c: any) => c.style === 5);
            expect(links.length > 0).toBe(opens);
        });
    }

    it('no link to draw asks for no link: the tenant address is not read', async () => {
        h.viewerPerms = ['request:accept'];
        h.queue = queueOf([row()]);
        h.tenantUrl = null;
        h.tenantReads = 0;
        await slash('dispatch');
        expect(h.tenantReads).toBe(0);
    });

    it('a Claim per row for a holder of request:accept', async () => {
        h.viewerPerms = ['request:accept'];
        h.queue = queueOf([row({ id: 'SR-A' }), row({ id: 'SR-B' })]);
        expect(claimButtons(await slash('dispatch')).map((b: any) => b.custom_id)).toEqual(['claim:SR-A', 'claim:SR-B']);
    });

    for (const word of ['watch', 'caution', 'hostile']) {
        it(`a row the rail asks a reason at (${word}) has no Claim and sends them to the app`, async () => {
            h.viewerPerms = ['request:accept'];
            h.queue = queueOf([row({ id: 'SR-RISK', assessment: word }), row({ id: 'SR-PLAIN' })]);
            const reply = await slash('dispatch');
            expect(claimButtons(reply).map((b: any) => b.custom_id)).toEqual(['claim:SR-PLAIN']);
            expect(reply.content).toContain(`#SR-RISK Medical, Yela, 6 min. ${BOT_NEEDS_REASON}`);
        });
    }

    for (const word of ['unknown', 'clear', 'trusted', 'not_checked']) {
        it(`a row the rail does not ask at (${word}) keeps its Claim`, async () => {
            h.viewerPerms = ['request:accept'];
            h.queue = queueOf([row({ id: 'SR-OK', assessment: word })]);
            expect(claimButtons(await slash('dispatch')).length).toBe(1);
        });
    }

    it('a location cannot restyle the reply', async () => {
        h.queue = queueOf([row({ location: '**Yela** ||x||' })]);
        expect((await slash('dispatch')).content).toContain('\\*\\*Yela\\*\\* \\|\\|x\\|\\|');
    });

    it('a failed link read costs the link and nothing else', async () => {
        h.viewerPerms = ['request:dispatch'];
        h.tenantUrl = null;
        h.queue = queueOf([row()]);
        const reply = await slash('dispatch');
        expect(reply.content).toContain('1 open.');
        expect(reply.components).toEqual([]);
    });
});

describe('Claim', () => {
    beforeEach(() => {
        h.viewerPerms = ['request:accept'];
        h.queue = queueOf([row({ id: 'SR-NEXT' })]);
    });

    it('goes through request:accept with only the id, and the list updates in place', async () => {
        const reply = await press('claim:SR-K3F9QZ');
        expect(h.dispatched).toEqual([{ action: 'request:accept', payload: { requestId: 'SR-K3F9QZ' } }]);
        expect(reply.content.split('\n')[0]).toBe('#SR-K3F9QZ: Claimed.');
        expect(claimButtons(reply).map((b: any) => b.custom_id)).toEqual(['claim:SR-NEXT']);
    });

    for (const bad of ['claim:', 'claim:../../x', 'claim:a b', `claim:${'x'.repeat(65)}`, 'claim:a,b']) {
        it(`a custom_id is untrusted: ${bad.slice(0, 20)} is refused before any read or action`, async () => {
            const reply = await press(bad);
            expect(reply.content).toBe(BOT_REFUSAL);
            expect(h.dispatched).toEqual([]);
        });
    }

    it('the dispatcher\'s refusal is the words at the row, and the list is drawn again', async () => {
        h.answers['request:accept'] = { status: 500, body: { success: false, message: 'Someone has already taken this request.' } };
        const reply = await press('claim:SR-GONE');
        expect(reply.content.split('\n')[0]).toBe('#SR-GONE: Someone has already taken this request.');
        expect(claimButtons(reply).length).toBe(1);
        expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'denied', action: 'claim' });
    });

    describe('a second press', () => {
        // A Claim shows nothing until its finish lands, so members press again, and the later finish is the one left on the message.
        for (const [what, words] of [['the first landed', 'Someone has already taken this request.'], ['both past the status read', 'Failed to accept request']] as const) {
            it(`${what}: the member on the row reads Claimed, and it is not audited as denied`, async () => {
                h.holds = true;
                h.answers['request:accept'] = { status: 500, body: { success: false, message: words } };
                const reply = await press('claim:SR-K3F9QZ');
                expect(reply.content.split('\n')[0]).toBe('#SR-K3F9QZ: Claimed.');
                expect(reply.content).not.toContain(words);
                expect(claimButtons(reply).map((b: any) => b.custom_id)).toEqual(['claim:SR-NEXT']);
                expect(h.holdAsks).toEqual([[BOT_ORG, 'SR-K3F9QZ', 5]]);
                expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'allowed', action: 'claim' });
            });
        }

        it('a member not on the row keeps the words and the denied record', async () => {
            h.holds = false;
            h.answers['request:accept'] = { status: 500, body: { success: false, message: 'Someone has already taken this request.' } };
            const reply = await press('claim:SR-TAKEN');
            expect(reply.content.split('\n')[0]).toBe('#SR-TAKEN: Someone has already taken this request.');
            expect(h.holdAsks).toEqual([[BOT_ORG, 'SR-TAKEN', 5]]);
            expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'denied', action: 'claim' });
        });

        it('a look that failed keeps the words and the denied record: never a success from a read that failed', async () => {
            h.holds = 'throws';
            h.answers['request:accept'] = { status: 500, body: { success: false, message: 'Someone has already taken this request.' } };
            const reply = await press('claim:SR-X');
            expect(reply.content.split('\n')[0]).toBe('#SR-X: Someone has already taken this request.');
            expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'denied', action: 'claim' });
        });

        for (const [what, answer, words] of [
            ['no permission', { status: 403, body: { message: 'Insufficient permissions' } }, BOT_REFUSAL],
            ['a ban landing', { status: 403, body: { code: 'ORG_BANNED', message: 'You are banned.' } }, BOT_REFUSAL],
            ['the session gone', { status: 401, body: { message: 'Unauthorized' } }, BOT_REFUSAL],
            ['the throttle', { status: 429, body: { message: 'Too many requests.' } }, 'Too many requests.'],
            ['the close', { status: 503, body: { message: 'Closed.' } }, BOT_SOMETHING_WRONG],
            ['a malformed request', { status: 400, body: { message: 'Bad.' } }, 'Bad.'],
        ] as const) {
            it(`a gate's refusal (${what}) is not the accept refusing: no look, and it stays a refusal even for a member on the row`, async () => {
                h.holds = true;
                h.answers['request:accept'] = answer;
                const reply = await press('claim:SR-X');
                expect(reply.content.split('\n')[0]).toBe(`#SR-X: ${words}`);
                expect(h.holdAsks).toEqual([]);
                expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'denied', action: 'claim' });
            });
        }

        it('an accept that went through asks nothing', async () => {
            h.holds = false;
            expect((await press('claim:SR-X')).content.split('\n')[0]).toBe('#SR-X: Claimed.');
            expect(h.holdAsks).toEqual([]);
        });
    });

    it('no permission is the one sentence at the row', async () => {
        h.answers['request:accept'] = { status: 403, body: { message: 'Insufficient permissions' } };
        expect((await press('claim:SR-X')).content.split('\n')[0]).toBe(`#SR-X: ${BOT_REFUSAL}`);
    });

    it('a ban or a suspension landing mid-command: the one sentence alone, the queue not drawn again and no Claim under it', async () => {
        for (const answer of [{ status: 403, body: { code: 'ORG_BANNED', message: 'You are banned.' } }, { status: 403, body: { message: 'Insufficient permissions' } }]) {
            h.answers['request:accept'] = answer;
            const reply = await press('claim:SR-X');
            expect(reply.content).toBe(`#SR-X: ${BOT_REFUSAL}`);
            expect(reply.content).not.toContain('SR-NEXT');
            expect(claimButtons(reply)).toEqual([]);
            expect(reply.components ?? []).toEqual([]);
        }
    });

    it('a caution word that appeared since the list was drawn sends them to the app, and nothing is claimed', async () => {
        h.verdict = { state: 'checked', word: 'caution', confidence: null, records: 1, subject: { id: 's', kind: 'person', handle: 'x' } };
        const reply = await press('claim:SR-X');
        expect(h.dispatched).toEqual([]);
        expect(reply.content.split('\n')[0]).toBe(`#SR-X: ${BOT_NEEDS_REASON}`);
    });

    it('a check that did not run does not stop the claim, as in the app', async () => {
        h.verdict = { state: 'not_checked' };
        await press('claim:SR-X');
        expect(dispatchedActions()).toEqual(['request:accept']);
    });

    it('claimed, and the list then refused: the claim stays said, and is not audited as denied', async () => {
        h.refusal = { status: 403, body: { message: 'Insufficient permissions' } };
        const reply = await press('claim:SR-X');
        expect(reply.content).toBe(`#SR-X: Claimed.\n${BOT_REFUSAL}`);
        expect(reply.components).toEqual([]);
        expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.command', outcome: 'allowed', action: 'claim' });
    });

    it('claimed, and the list could not be read again: says both, and takes the buttons away', async () => {
        h.queueThrows = true;
        const reply = await press('claim:SR-X');
        expect(reply.content).toBe(`#SR-X: Claimed.\n${BOT_QUEUE_UNREAD}`);
        expect(reply.components).toEqual([]);
    });

    it('a request id cannot restyle the reply', async () => {
        h.answers['request:accept'] = { status: 400, body: { message: '**no**' } };
        expect((await press('claim:SR-X')).content.split('\n')[0]).toBe('#SR-X: \\*\\*no\\*\\*');
    });
});

describe('/move', () => {
    const ORDER = [{ name: 'member', value: TARGET_DISCORD }, { name: 'net', value: 'radio-rescue' }];
    const outcome = (o: string) => ({ status: 200, body: { success: true, data: [{ targetUserId: 77, outcome: o }] } });

    it('no door: refused before any target is looked up, so it is no member oracle', async () => {
        const reply = await slash('move', ORDER);
        expect(reply.content).toBe(BOT_REFUSAL);
        expect(h.finderCalls).toEqual([]);
        expect(h.dispatched).toEqual([]);
    });

    it('no door: a linked target and an unlinked one read byte-equal', async () => {
        const linked = await slash('move', ORDER);
        h.target = null;
        const unlinked = await slash('move', ORDER);
        expect(unlinked).toEqual(linked);
    });

    it('comms:manage opens the door, and the order goes through comms:move', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('moved');
        const reply = await slash('move', [...ORDER, { name: 'reason', value: 'Fuel' }]);
        expect(h.dispatched).toEqual([{ action: 'comms:move', payload: { targetUserIds: [77], roomName: 'radio-rescue', reason: 'Fuel' } }]);
        expect(reply.content).toBe('Moved Chen to Rescue 1.');
    });

    it('leading a unit opens the door too', async () => {
        h.led = [3];
        h.answers['comms:move'] = outcome('asked');
        expect((await slash('move', ORDER)).content).toBe('Asked Chen.');
        expect(h.finderCalls).toEqual([TARGET_DISCORD]);
    });

    it('the three outcomes, and the plain refusal', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('invited');
        expect((await slash('move', ORDER)).content).toBe('Invited Chen.');
        h.answers['comms:move'] = outcome('refused');
        expect((await slash('move', ORDER)).content).toBe(MOVE_REFUSED_WORDS);
    });

    it('past the door: an unlinked target, a departed one and one who cannot join read alike', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('refused');
        const cannotJoin = await slash('move', ORDER);
        h.dispatched = [];
        h.target = null;
        expect(await slash('move', ORDER)).toEqual(cannotJoin);
        h.target = { id: 77, name: 'Chen', organizationId: BOT_ORG, departedAt: '2026-01-01' };
        expect(await slash('move', ORDER)).toEqual(cannotJoin);
        expect(h.dispatched).toEqual([]);
    });

    it('a lead\'s target outside their units reads as one who is not linked', async () => {
        h.led = [3];
        h.answers['comms:move'] = { status: 403, body: { message: 'Insufficient permissions' } };
        const outside = await slash('move', ORDER);
        h.target = null;
        expect(await slash('move', ORDER)).toEqual(outside);
        expect(outside.content).toBe(MOVE_REFUSED_WORDS);
    });

    it('a member option that is not a Discord id looks nobody up', async () => {
        h.viewerPerms = ['comms:manage'];
        await slash('move', [{ name: 'member', value: 'not-an-id' }, { name: 'net', value: 'radio-rescue' }]);
        expect(h.finderCalls).toEqual([]);
    });

    it('the app\'s own words stay the app\'s', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = { status: 400, body: { success: false, message: 'Pick a net to move them to.' } };
        expect((await slash('move', ORDER)).content).toBe('Pick a net to move them to.');
    });

    it('a member\'s name cannot restyle the reply', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('asked');
        h.target = { id: 77, name: '`Chen`\n# big', organizationId: BOT_ORG, departedAt: null };
        expect((await slash('move', ORDER)).content).toBe('Asked \\`Chen\\` # big.');
    });

    it('the order stands if the net\'s name cannot be read', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('moved');
        h.netName = null;
        expect((await slash('move', ORDER)).content).toBe('Moved Chen.');
    });

    it('autocomplete: no door, no list, and no net is read', async () => {
        h.voiceNets = [net()];
        expect(await choices('move', [{ name: 'net', value: '', focused: true }])).toEqual([]);
    });

    it('autocomplete: the rooms an order can name, by the name they are known by', async () => {
        h.led = [3];
        h.voiceNets = [net(), net({ key: 'd', carrier: 'discord_voice', room: null, name: 'Bay' }), net({ key: 'o', room: roomForOperation('22222222-2222-4222-8222-222222222222'), name: 'Op net' }), net({ key: 'r', room: 'radio-rescue', name: 'Rescue' })];
        const offered = await choices('move', [{ name: 'net', value: 'res', focused: true }]);
        expect(offered).toEqual([{ name: 'Rescue', value: 'radio-rescue' }]);
        expect((await choices('move', [{ name: 'net', value: '', focused: true }])).map((c) => c.name)).toEqual(['Command', 'Rescue']);
    });

    it('autocomplete: a standing Discord net with its channel, by its discord-voice- room, only while the worker sees the guild', async () => {
        h.led = [3];
        const bay = net({ key: 'd', scope: 'standing', carrier: 'discord_voice', room: null, name: 'Hangar Bay', discordChannelId: '700000000000000031' });
        const unbound = net({ key: 'u', scope: 'standing', carrier: 'discord_voice', room: null, name: 'Unbound', discordChannelId: null });
        h.voiceNets = [net({ scope: 'standing' }), bay, unbound];
        h.sight = 'seen';
        expect(await choices('move', [{ name: 'net', value: '', focused: true }])).toEqual([
            { name: 'Command', value: 'radio-command' },
            { name: 'Hangar Bay', value: 'discord-voice-700000000000000031' },
        ]);
        for (const sight of ['unseen', 'throws'] as const) {
            h.sight = sight;
            expect((await choices('move', [{ name: 'net', value: '', focused: true }])).map((c) => c.name)).toEqual(['Command']);
        }
    });

    it('a move onto a Discord net is told by the net\'s own name', async () => {
        h.viewerPerms = ['comms:manage'];
        h.answers['comms:move'] = outcome('moved');
        h.voiceNets = [net({ key: 'd', scope: 'standing', carrier: 'discord_voice', room: null, name: 'Hangar Bay', discordChannelId: '700000000000000031' })];
        expect((await slash('move', [{ name: 'member', value: TARGET_DISCORD }, { name: 'net', value: 'discord-voice-700000000000000031' }])).content).toBe('Moved Chen to Hangar Bay.');
    });

    it('autocomplete past its own limit is an empty list, never an error', async () => {
        for (let i = 0; i < 120; i++) botAutocompleteLimiter.check(`${BOT_ORG}:5`);
        expect(await choices('onduty', [{ name: 'role', value: '', focused: true }])).toEqual([]);
    });
});

describe('nothing in a reply is the interaction\'s token', () => {
    it('never in content or anywhere in the finish body', async () => {
        h.queue = queueOf([row()]);
        expect(JSON.stringify(await slash('dispatch'))).not.toContain(BOT_TOKEN);
    });
});
