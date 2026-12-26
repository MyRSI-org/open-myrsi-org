// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';

// =============================================================================
// The whole command set: exactly five names, on one guild only, and nothing that hands Discord the decision about who may use one. A guard across what Discord is told, what the
// route answers and what the plan draws: a sixth name, or a name with no handler, fails here.
//
// Mutation-proved (mutate3.mjs): a sixth name added; a name dropped from BOT_COMMANDS; putGuildCommands posting to the global path; `default_member_permissions` set; a `contexts` field added.
// =============================================================================

vi.mock('../lib/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db')>()) }));

const { BOT_COMMAND_SET, BOT_COMMANDS_REV } = await import('../lib/commsBot/commandSet');
const { BOT_AUTOCOMPLETES, BOT_COMMANDS, BOT_COMPONENTS } = await import('../lib/commsBot/commands');
const { putGuildCommands } = await import('../lib/discord');

const APP = '100000000000000001';
const GUILD = '200000000000000002';
const FIVE = ['dispatch', 'move', 'nets', 'offduty', 'onduty'];

afterEach(() => { vi.unstubAllGlobals(); });

describe('the five names', () => {
    it('Discord is told exactly these, and no other', () => {
        expect(BOT_COMMAND_SET.map((c) => c.name).sort()).toEqual(FIVE);
    });

    it('each has a handler, and no handler has no name', () => {
        expect(Object.keys(BOT_COMMANDS).sort()).toEqual(FIVE);
    });

    it('No emergency message, nothing that spends, nothing destructive, no status board', () => {
        const words = BOT_COMMAND_SET.map((c) => `${c.name} ${c.description}`).join(' ').toLowerCase();
        for (const left of ['emergency', 'eam', 'spend', 'pay', 'delete', 'disconnect', 'approve', 'status']) expect(words, left).not.toContain(left);
    });

    it('the buttons are Claim (the list updates in place) and the emergency message Acknowledge (answered privately)', () => {
        expect(Object.keys(BOT_COMPONENTS)).toEqual(['claim', 'eam_ack']);
        expect(BOT_COMPONENTS.claim.defer).toBe('update');
        expect(BOT_COMPONENTS.eam_ack.defer).toBe('reply');
    });

    it('every autocomplete option has its handler, and every handler its option', () => {
        const named = BOT_COMMAND_SET
            .filter((c) => 'options' in c && (c.options as ReadonlyArray<{ autocomplete?: boolean }>).some((o) => o.autocomplete === true))
            .map((c) => c.name)
            .sort();
        expect(Object.keys(BOT_AUTOCOMPLETES).sort()).toEqual(named);
    });

    it('/onduty takes a role and needs none: an org with no words has a plain on and off', () => {
        const onduty = BOT_COMMAND_SET.find((c) => c.name === 'onduty') as { options: ReadonlyArray<{ name: string; required: boolean; autocomplete: boolean }> };
        expect(onduty.options.map((o) => [o.name, o.required, o.autocomplete])).toEqual([['role', false, true]]);
    });

    it('/move names a member by Discord\'s own user option, never a typed id', () => {
        const move = BOT_COMMAND_SET.find((c) => c.name === 'move') as { options: ReadonlyArray<{ name: string; type: number; required: boolean }> };
        expect(move.options.map((o) => [o.name, o.type, o.required])).toEqual([['member', 6, true], ['net', 3, true], ['reason', 3, false]]);
    });

    it('holds the revision the row records', () => {
        expect(Number.isInteger(BOT_COMMANDS_REV) && BOT_COMMANDS_REV >= 1).toBe(true);
    });
});

describe('what Discord is not asked to decide', () => {
    for (const command of BOT_COMMAND_SET) {
        it(`${command.name}: no default_member_permissions, so no Discord role is authority`, () => {
            expect(command).not.toHaveProperty('default_member_permissions');
        });

        it(`${command.name}: no global-only fields on a guild's command (Discord takes contexts and integration_types on global commands only)`, () => {
            expect(command).not.toHaveProperty('contexts');
            expect(command).not.toHaveProperty('integration_types');
        });
    }
});

describe('on one guild only', () => {
    function record() {
        const calls: Array<{ url: string; method: string | undefined; body: unknown; signal: unknown }> = [];
        vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
            calls.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body)), signal: init?.signal });
            return new Response('[]', { status: 200 });
        });
        return calls;
    }

    it('PUTs the set to that guild\'s path, bounded by a timeout, and never the global one', async () => {
        const calls = record();
        const answer = await putGuildCommands('tok', APP, GUILD, BOT_COMMAND_SET);
        expect(answer.ok).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(`https://discord.com/api/v10/applications/${APP}/guilds/${GUILD}/commands`);
        expect(calls[0].method).toBe('PUT');
        expect((calls[0].body as Array<{ name: string }>).map((c) => c.name).sort()).toEqual(FIVE);
        expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    });

    it('an id that is not a snowflake calls nobody: it would go straight into the path', async () => {
        const calls = record();
        expect((await putGuildCommands('tok', '../../users/@me', GUILD, [])).ok).toBe(false);
        expect((await putGuildCommands('tok', APP, '../x', [])).ok).toBe(false);
        expect(calls).toEqual([]);
    });
});
