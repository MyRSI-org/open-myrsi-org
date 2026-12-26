import { describe, it, expect, vi, beforeEach } from 'vitest';

// Phase 2 control-plane security: the assign action must (a) refuse a target who
// is not a member of the caller's org (BOLA), and (b) when it does call the shard,
// send the operator's DISCORD id resolved server-side — never the MyRSI user id,
// and never let the client supply a Discord id. ACARS sender name is server-forced.

const h = vi.hoisted(() => ({
    userRow: null as { id: number; discord_id: string | null } | null,
    audits: [] as Record<string, unknown>[],
}));

vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) =>
        key === 'STARCOMMS_API_KEY' ? 'scok_test_key'
        : key === 'STARCOMMS_BASE_URL' ? 'https://shard.example.org'
        : null,
}));

vi.mock('../lib/audit', () => ({ securityAudit: (f: Record<string, unknown>) => { h.audits.push(f); } }));

vi.mock('../lib/ssrfGuard', () => ({
    safeShardFetch: vi.fn(async () => ({ status: 200, body: '{}' })),
}));

vi.mock('../lib/db/common', () => {
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.is = () => builder;
    builder.maybeSingle = async () => ({ data: h.userRow, error: null });
    builder.in = async () => ({ data: [], error: null });
    return { supabase: { from: () => builder } };
});

import {
    StarCommsUnconfirmed, assignStarCommsOperator, moveStarCommsOperator, sendStarCommsAcars, setStarCommsOperation, starCommsAlertTypeOf,
} from '../lib/starcomms';
import { starCommsActions } from '../api/actions/starcomms';
import { starCommsAcarsLimiter, starCommsWriteLimiter } from '../lib/authRateLimit';
import type { User } from '../types';
import { safeShardFetch } from '../lib/ssrfGuard';

const mockFetch = safeShardFetch as unknown as ReturnType<typeof vi.fn>;

function lastBody(): any {
    const call = mockFetch.mock.calls.at(-1);
    return call ? JSON.parse((call[1] as any).body) : null;
}

beforeEach(() => {
    h.userRow = null;
    h.audits.length = 0;
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ status: 200, body: '{}' });
    starCommsAcarsLimiter._reset();
    starCommsWriteLimiter._reset();
});

describe('assignStarCommsOperator — BOLA + Discord-id resolution', () => {
    it('refuses a target not in the caller org (no shard call)', async () => {
        h.userRow = null; // target not found in org
        await expect(assignStarCommsOperator('org-1', 42, 'net_a', 'assign')).rejects.toThrow(/not a member/i);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('refuses a target with no Discord id (cannot be a Star Comms operator)', async () => {
        h.userRow = { id: 42, discord_id: null };
        await expect(assignStarCommsOperator('org-1', 42, 'net_a', 'assign')).rejects.toThrow();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sends the resolved DISCORD id (not the MyRSI id) to the shard for an in-org member', async () => {
        h.userRow = { id: 42, discord_id: 'disc-999' };
        await assignStarCommsOperator('org-1', 42, 'net_a', 'assign');
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const body = lastBody();
        expect(body.userId).toBe('disc-999');   // Discord id, resolved server-side
        expect(body.userId).not.toBe(42);        // never the MyRSI id
        expect(body.netUid).toBe('net_a');
        expect(body.action).toBe('assign');
    });

    it('rejects invalid action / net / target before any shard call', async () => {
        h.userRow = { id: 42, discord_id: 'disc-999' };
        await expect(assignStarCommsOperator('org-1', 42, 'net_a', 'nuke' as any)).rejects.toThrow();
        await expect(assignStarCommsOperator('org-1', 0, 'net_a', 'assign')).rejects.toThrow();
        await expect(assignStarCommsOperator('org-1', 42, '', 'assign')).rejects.toThrow();
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe('ACARS + operation writes', () => {
    it('ACARS forwards the server-supplied senderName and bounds the text', async () => {
        await sendStarCommsAcars('org-1', 'Form up', 'Dispatcher Bravo', 'critical');
        const body = lastBody();
        expect(body.alertType).toBe('critical');
        expect(body.text).toBe('Form up');
        expect(body.senderName).toBe('Dispatcher Bravo');
        await expect(sendStarCommsAcars('org-1', '   ', 'x', 'critical')).rejects.toThrow(/empty/i);
        await sendStarCommsAcars('org-1', 'a'.repeat(280), 'x', 'emergency');
        await expect(sendStarCommsAcars('org-1', 'a'.repeat(281), 'x', 'emergency')).rejects.toThrow(/too long/i);
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('operation open/close posts a boolean open flag', async () => {
        await setStarCommsOperation('org-1', true);
        expect(lastBody()).toEqual({ open: true });
        await setStarCommsOperation('org-1', false);
        expect(lastBody()).toEqual({ open: false });
    });
});

describe('an alert always names its type (left out, the shard makes it an emergency)', () => {
    it('a tab from before the picker is sent as Non-emergency; a type we do not know is refused', async () => {
        await starCommsActions['starcomms:acars']({ organizationId: 'org-1', text: 'Hi', user: { id: 7, name: 'Ann' } as User });
        expect(lastBody()).toEqual({ text: 'Hi', senderName: 'Ann', alertType: 'non-emergency' });
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.acars', alertType: 'non-emergency', actorUserId: 7 })]);
        for (const bad of [null, '', 'EMERGENCY', 1]) expect(() => starCommsAlertTypeOf(bad)).toThrow('Choose an alert type.');
    });
});

describe('a move is on to the new net, then off the old one', () => {
    const sent = () => mockFetch.mock.calls.map((c) => { const b = JSON.parse((c[1] as { body: string }).body); return `${b.action} ${b.netUid}`; });
    const ok = { status: 200, body: '{"ok":true}' };
    beforeEach(() => { h.userRow = { id: 42, discord_id: 'disc-999' }; });

    it('both taken: left, in that order', async () => {
        await expect(moveStarCommsOperator('org-1', 42, 'net_b', 'net_a')).resolves.toBe('left');
        expect(sent()).toEqual(['assign net_b', 'unassign net_a']);
    });

    it.each([
        ['refused', { status: 403, body: '' }],
        ['unconfirmed', { status: 503, body: '' }],
    ])('the new net not taken (%s): it throws and the old net is not touched', async (_n, res) => {
        mockFetch.mockResolvedValueOnce(res);
        await expect(moveStarCommsOperator('org-1', 42, 'net_b', 'net_a')).rejects.toThrow();
        expect(sent()).toEqual(['assign net_b']);
    });

    it.each([
        ['refused', { status: 404, body: '' }],
        ['refused', { status: 200, body: '{"ok":false}' }],
        ['unconfirmed', { status: 502, body: '' }],
    ])('the old net not left: answers %s, and the action files the whole move', async (oldNet, res) => {
        mockFetch.mockResolvedValueOnce(ok).mockResolvedValueOnce(res);
        await expect(starCommsActions['starcomms:assign']({ organizationId: 'org-1', targetUserId: 42, netUid: 'net_b', fromNetUid: 'net_a', action: 'move' }))
            .resolves.toEqual({ success: true, oldNet });
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.assign', assignAction: 'move', netUid: 'net_b', fromNetUid: 'net_a', oldNet })]);
    });

    it('refuses the same net, no old net, and somebody of another org, before any shard call', async () => {
        await expect(moveStarCommsOperator('org-1', 42, 'net_a', 'net_a ')).rejects.toThrow(/already on that net/);
        await expect(moveStarCommsOperator('org-1', 42, 'net_a', '')).rejects.toThrow(/Invalid net/);
        h.userRow = null;
        await expect(moveStarCommsOperator('org-1', 42, 'net_b', 'net_a')).rejects.toThrow(/not a member/i);
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe('what a failed command may claim', () => {
    const coded = (code: string) => Object.assign(new Error('upstream words'), { code });
    const run = () => starCommsActions['starcomms:acars']({ organizationId: 'org-1', text: 'Hi', alertType: 'critical', user: { id: 7, name: 'Ann' } as User });

    it.each([
        ['a timeout', new Error('Shard request timed out.')],
        ['a cut-short answer', new Error('Shard response was cut short.')],
        ['an answer past the size limit', new Error('Shard response exceeded size limit.')],
        ['a dropped connection', coded('ECONNRESET')],
        ['a TLS stream broken after the command', coded('ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC')],
        ['a quiet line once connected', coded('ETIMEDOUT')],
        ['a 5xx', { status: 504, body: 'gateway words' }],
    ])('%s may have landed: said so, coded, and filed under its own event', async (_n, outcome) => {
        if (outcome instanceof Error) mockFetch.mockRejectedValueOnce(outcome); else mockFetch.mockResolvedValueOnce(outcome);
        const e = await run().then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(StarCommsUnconfirmed);
        expect(e).toMatchObject({ clientCode: 'STARCOMMS_UNCONFIRMED', message: expect.stringContaining('may already be out') });
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.acars.unconfirmed', actorUserId: 7, alertType: 'critical', organizationId: 'org-1' })]);
    });

    it.each([
        ['no such host', Object.assign(coded('ENOTFOUND'), { syscall: 'getaddrinfo' }), /nothing was sent/],
        ['a refused connection', Object.assign(coded('ECONNREFUSED'), { syscall: 'connect' }), /nothing was sent/],
        ['no address that connects', Object.assign(new AggregateError([]), { code: 'ETIMEDOUT' }), /nothing was sent/],
        ['a certificate refused', coded('CERT_HAS_EXPIRED'), /nothing was sent/],
        ['a private address', new Error('SSRF: host resolves to a private/reserved address.'), /Shard Base URL/],
        ['a redirect', new Error('Shard returned a redirect. Refusing to follow.'), /Shard Base URL/],
        ['a key without the scope', { status: 403, body: 'scok_test_key' }, /write:acars scope/],
        ['the shard limiting', { status: 429, body: '' }, /Wait a moment/],
        ['a 200 that says no', { status: 200, body: '{"ok":false,"error":"secret words"}' }, /did not accept this/],
    ])('%s did not land: plain words, no code, nothing filed', async (_n, outcome, words) => {
        if (outcome instanceof Error) mockFetch.mockRejectedValueOnce(outcome); else mockFetch.mockResolvedValueOnce(outcome);
        const e = await run().then(() => null, (x: unknown) => x) as Error;
        expect(e).not.toBeInstanceOf(StarCommsUnconfirmed);
        expect(e.message).toMatch(words);
        expect(e.message).not.toMatch(/scok_|upstream|secret|SSRF/);
        expect(h.audits).toEqual([]);
    });

    it.each(['', 'OK', '<html>', '[]', '{"ok":true}'])('any other 2xx is done, whatever its body (%j)', async (body) => {
        mockFetch.mockResolvedValueOnce({ status: 202, body });
        await expect(run()).resolves.toEqual({ success: true });
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.acars' })]);
    });
});

describe('every command that may have landed is filed, not the alert alone', () => {
    const gone = { status: 503, body: '' };
    it('the operation', async () => {
        mockFetch.mockResolvedValueOnce(gone);
        await expect(starCommsActions['starcomms:operation']({ organizationId: 'org-1', open: true, user: { id: 7 } as User })).rejects.toBeInstanceOf(StarCommsUnconfirmed);
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.operation.unconfirmed', open: true, actorUserId: 7 })]);
    });

    it('the first half of a move', async () => {
        h.userRow = { id: 42, discord_id: 'disc-999' };
        mockFetch.mockResolvedValueOnce(gone);
        await expect(starCommsActions['starcomms:assign']({ organizationId: 'org-1', targetUserId: 42, netUid: 'net_b', fromNetUid: 'net_a', action: 'move', user: { id: 7 } as User }))
            .rejects.toBeInstanceOf(StarCommsUnconfirmed);
        expect(h.audits).toEqual([expect.objectContaining({ event: 'starcomms.assign.unconfirmed', assignAction: 'move', netUid: 'net_b', fromNetUid: 'net_a' })]);
    });
});
