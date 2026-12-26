import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// A stand-in for the one read resolveEamPing makes (synced_discord_roles by id AND org).
const rolesFake = vi.hoisted(() => ({
    rows: [] as Array<{ id: string; organization_id: string }>,
    error: null as { code: string; message: string } | null,
    queries: [] as Array<{ id: unknown; org: unknown }>,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (table: string) => {
            const eq: Record<string, unknown> = {};
            const b: Record<string, unknown> = {
                select: () => b,
                eq: (c: string, v: unknown) => { eq[c] = v; return b; },
                maybeSingle: async () => {
                    if (table !== 'synced_discord_roles') throw new Error(`unexpected read of ${table}`);
                    rolesFake.queries.push({ id: eq.id, org: eq.organization_id });
                    if (rolesFake.error) return { data: null, error: rolesFake.error };
                    return { data: rolesFake.rows.find((r) => r.id === eq.id && r.organization_id === eq.organization_id) ?? null, error: null };
                },
            };
            return b;
        },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: () => undefined,
}));
beforeEach(() => { rolesFake.rows = []; rolesFake.error = null; rolesFake.queries = []; });

const { buildMentionContent } = await import('../lib/discord');
const { resolveEamPing } = await import('../lib/db/eam');
const { SecurityDenial } = await import('../lib/errors');

// =============================================================================
// Discord mention gate
// =============================================================================
// Three Discord behaviours make pings a silent-failure minefield, and all three
// are encoded in buildMentionContent + sendDiscordChannelMessage:
//
//  1. A mention inside an EMBED never notifies anyone. Only `content` pings.
//  2. Without allowed_mentions, Discord parses mentions OUT OF CONTENT by
//     default — so any path that puts member-authored text in `content` is a
//     mass-ping primitive. sendDiscordChannelMessage now suppresses by default.
//  3. `parse` and an explicit id array must not name the same TYPE or the API
//     400s: parse:['everyone'] + roles:[id] is legal, parse:['roles'] + roles
//     is not.
//
// The EAM's pre-existing unconditional @here is the highest-consequence message
// in the product. A configured role is ADDED to it, never substituted, and that
// is asserted here because a merge-order slip would kill it silently.

describe('buildMentionContent', () => {
    it('returns nothing when there is nothing to ping', () => {
        expect(buildMentionContent({})).toEqual({});
        expect(buildMentionContent({ roleId: null, here: false })).toEqual({});
        expect(buildMentionContent({ roleId: '' })).toEqual({});
    });

    it('pings a role via content, because an embed mention notifies nobody', () => {
        const m = buildMentionContent({ roleId: '123456789012345678' });
        expect(m.content).toBe('<@&123456789012345678>');
        expect(m.allowed_mentions).toEqual({ parse: [], roles: ['123456789012345678'] });
    });

    it('keeps @here working on its own', () => {
        const m = buildMentionContent({ here: true });
        expect(m.content).toBe('@here');
        expect(m.allowed_mentions).toEqual({ parse: ['everyone'] });
    });

    it('combines @here and a role without putting the same type in both places', () => {
        const m = buildMentionContent({ here: true, roleId: '123456789012345678' });
        expect(m.content).toBe('@here <@&123456789012345678>');
        expect(m.allowed_mentions?.parse).toEqual(['everyone']);
        expect(m.allowed_mentions?.roles).toEqual(['123456789012345678']);
        // parse:['roles'] alongside an explicit roles array is a 400 from Discord.
        expect(m.allowed_mentions?.parse).not.toContain('roles');
    });

    it('@everyone supersedes @here rather than combining with it', () => {
        // Both map to the same allowed_mentions permission, so emitting "@here
        // @everyone" would notify the same people twice in one message.
        const m = buildMentionContent({ here: true, everyone: true });
        expect(m.content).toBe('@everyone');
        expect(m.content).not.toContain('@here');
        expect(m.allowed_mentions).toEqual({ parse: ['everyone'] });
    });

    it('@everyone still carries a role when both are chosen', () => {
        const m = buildMentionContent({ everyone: true, roleId: '123456789012345678' });
        expect(m.content).toBe('@everyone <@&123456789012345678>');
        expect(m.allowed_mentions).toEqual({ parse: ['everyone'], roles: ['123456789012345678'] });
    });

    it('ignores a role id that is not a snowflake rather than interpolating it', () => {
        // These reach Discord inside `<@&...>`. Junk must not be echoed there.
        for (const bad of ['everyone', '@everyone', 'abc', '12', '<@&123>']) {
            expect(buildMentionContent({ roleId: bad }), bad).toEqual({});
        }
    });

    it('still pings @here when the configured role is junk', () => {
        // Degrading to "no ping at all" would be worse than degrading to @here.
        const m = buildMentionContent({ here: true, roleId: 'not-a-snowflake' });
        expect(m.content).toBe('@here');
        expect(m.allowed_mentions).toEqual({ parse: ['everyone'] });
    });
});

// The remaining guarantees live at call sites, so they are asserted against
// comment-stripped source. Stripping is required, not tidiness: these files
// discuss allowed_mentions and @here in prose, and a raw scan would be satisfied
// by the explanation rather than the code.
function code(rel: string): string {
    const raw = readFileSync(resolve(process.cwd(), rel), 'utf8').split('\r\n').join('\n');
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    if (stripped.length >= raw.length) throw new Error(`stripComments removed nothing from ${rel}`);
    return stripped;
}

describe('sendDiscordChannelMessage suppresses mentions by default', () => {
    const src = code('lib/discord.ts');

    it('injects an empty parse list when the caller supplies none', () => {
        expect(src).toMatch(/allowed_mentions:\s*\{\s*parse:\s*\[\]\s*as\s*string\[\]\s*\}/);
    });

    it('lets an explicit caller value win — the default must not clobber a real ping', () => {
        // The spread order is the whole guarantee: default first, caller second.
        expect(src).toMatch(/\{\s*allowed_mentions:\s*\{\s*parse:\s*\[\]\s*as\s*string\[\]\s*\},\s*\.\.\.\(content as Record<string, unknown>\)\s*\}/);
    });

    it('sends the merged payload, not the original content object', () => {
        // Scoped to this one function: other senders in the file (message edits,
        // scheduled events) legitimately have their own `content` variable, so a
        // file-wide assertion here would be wrong rather than strict.
        const fn = src.slice(src.indexOf('export async function sendDiscordChannelMessage'));
        const body = fn.slice(0, fn.indexOf('\nexport '));
        expect(body.length).toBeGreaterThan(200);
        expect(body).toMatch(/body:\s*JSON\.stringify\(payload\)/);
        expect(body).not.toMatch(/body:\s*JSON\.stringify\(content\)/);
    });
});

// The EAM's ping moved with the emergency message to lib/db/eam.ts. These four guarantees used to be
// source scans of lib/db/system.ts; they are now BEHAVIOUR, run on resolveEamPing itself over a stand-in
// for the role lookup (the send path's order — resolved before anything is written, a refusal leaving
// nothing behind — is pinned end to end in tests/eamPingTarget.test.ts and tests/eamSend.test.ts).
describe('the EAM ping', () => {
    const ORG = 'a0000000-0000-4000-8000-00000000000a';
    const OWN = '200000000000000001';
    const FOREIGN = '200000000000000002';
    const roles = [{ id: OWN, organization_id: ORG }, { id: FOREIGN, organization_id: 'b0000000-0000-4000-8000-00000000000b' }];

    it('keeps @here plus any configured role for a client that sends no choice', async () => {
        // An older client sends no field at all and must keep exactly what it had. Losing this would
        // silently stop the most safety-critical message pinging anyone.
        rolesFake.rows = roles;
        await expect(resolveEamPing(undefined, ORG)).resolves.toEqual({ legacy: true });
        await expect(resolveEamPing(null, ORG)).resolves.toEqual({ legacy: true });
        // …and 'none' is a choice, not an absence.
        await expect(resolveEamPing('none', ORG)).resolves.toEqual({});
        expect(rolesFake.queries).toEqual([]);
    });

    it('asserts a payload-supplied role is in the caller\'s org before it can reach Discord', async () => {
        rolesFake.rows = roles;
        await expect(resolveEamPing(OWN, ORG)).resolves.toEqual({ roleId: OWN });
        await expect(resolveEamPing(FOREIGN, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        // The lookup is asked of THIS org, by the role id — never by name, never unscoped.
        expect(rolesFake.queries.every((q) => q.org === ORG && (q.id === OWN || q.id === FOREIGN))).toBe(true);
        expect(rolesFake.queries).toHaveLength(2);
    });

    it('refuses a value that is not a snowflake before any lookup', async () => {
        for (const bad of ['@everyone', '<@&123>', 'abc', '12']) {
            await expect(resolveEamPing(bad, ORG), bad).rejects.toThrow(/Invalid Discord ID for pingTarget/);
        }
        expect(rolesFake.queries).toEqual([]);
    });

    it('degrades rather than blocking when the role cannot be verified', async () => {
        // An EAM is the emergency path. Refusing to transmit because a role lookup failed would be
        // the worst possible trade: no ping, and the message goes.
        rolesFake.error = { code: 'PGRST000', message: 'down' };
        await expect(resolveEamPing(OWN, ORG)).resolves.toEqual({});
    });
});

describe('operation announcements ping on post but never on edit', () => {
    const src = code('lib/discord.ts');

    it('the post path builds a mention', () => {
        expect(src).toMatch(/const mention = buildMentionContent\(\{ roleId: opts\.pingRoleId \}\)/);
    });

    it('the EDIT path does not', () => {
        // Re-pinging everyone because someone fixed a typo is the fastest way to get
        // the channel muted.
        const editFn = src.slice(src.indexOf('export async function editOperationAnnouncementEmbed'));
        const body = editFn.slice(0, editFn.indexOf('\n}'));
        expect(body).not.toMatch(/buildMentionContent|allowed_mentions|content:/);
    });
});

describe('the ping target is server-side configuration', () => {
    const src = code('api/actions/operations.ts');

    it('is read from settings, not accepted on the RPC payload', () => {
        expect(src).toMatch(/getOperationAnnouncePingRoleId/);
        expect(src).toMatch(/operationAnnouncePingRoleId/);
        // A payload-supplied snowflake would hand every op creator an @-mention
        // primitive and need its own in-org validation.
        expect(src).not.toMatch(/pingRoleId\s*\}\s*:\s*\w*Payload/);
    });
});
