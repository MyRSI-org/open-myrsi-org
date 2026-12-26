import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// lib/push.ts — five thin wrappers over notify()
// =============================================================================
// The emergency message and the system broadcast both left it, and nothing else used it.
// Every wrapper still throws without an organizationId BEFORE anything is written or sent.
// The rest pins the mapping onto `notify()` — the row's kind/category/subject/link/voice
// are lifted from `payload.notice`, `type` comes from the push `tag`, a builder becomes
// `perRecipient`, the transport fields are forwarded on `push`, and `notice` never crosses
// to the wire.
//
// `../lib/db/notifications.js` is mocked: the wrapper's job ends at the notify() call, and
// audience resolution / row writes / the emit / the push leg are pinned by
// tests/notificationSpine.test.ts against the real module.

const h = vi.hoisted(() => {
    const notify = vi.fn(async (_input: unknown) => ({ recipientIds: [1], notificationIds: [1000] }));
    const warn = vi.fn();
    const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn,
        error: vi.fn(),
        child: (): unknown => logger,
    };
    return { notify, warn, logger };
});

vi.mock('../lib/db/notifications.js', () => ({ notify: h.notify }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import {
    sendPushToUsers,
    sendPushToRoles,
    sendPushToStaff,
    sendPushToCommand,
    sendPushToPermission,
} from '../lib/push';
import * as pushModule from '../lib/push';
import type { PushPayload, PushPayloadBuilder, RecipientProfile } from '../lib/push';

const ORG = 'org-1';
const NO_ORG = undefined as unknown as string;

const plain: PushPayload = { title: 't', body: 'b' };

/** A payload the way a converted call site writes it: transport fields + a full notice. */
const full: PushPayload = {
    title: 'Deposit awaiting confirmation',
    body: 'A deposit is awaiting confirmation.',
    tag: 'finance',
    icon: '/icons/finance.png',
    requireInteraction: true,
    renotify: true,
    data: { type: 'finance', url: '/?view=finances' },
    notice: {
        kind: 'action',
        category: 'work',
        source: 'finance',
        sourceId: '42',
        link: 'finances',
        // A voice the spine admits on a work notice (the uplift runner's). The org voice is the
        // emergency message's alone — tests/notifyVoiceInvariant.test.ts holds that rule.
        voice: 'build',
        metadata: { entryId: 42 },
        excludeUserIds: [7],
    },
};

/** The one notify() input the last wrapper call produced. */
function lastNotifyInput(): Record<string, any> {
    expect(h.notify).toHaveBeenCalledTimes(1);
    return h.notify.mock.calls[0][0] as unknown as Record<string, any>;
}

/** True when `key` is an own property anywhere in a plain-object tree (functions are opaque). */
function hasKeyDeep(v: unknown, key: string): boolean {
    if (v === null || typeof v !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(v, key)) return true;
    return Object.values(v as Record<string, unknown>).some(child => hasKeyDeep(child, key));
}

beforeEach(() => {
    h.notify.mockClear();
    h.warn.mockClear();
});

// -----------------------------------------------------------------------------
// Every wrapper refuses an unscoped fan-out before anything happens
// -----------------------------------------------------------------------------
describe('push wrappers — organizationId is required', () => {
    const cases: Array<[string, (org: string) => Promise<void>]> = [
        ['sendPushToUsers', org => sendPushToUsers([1, 2], plain, org)],
        ['sendPushToRoles', org => sendPushToRoles([2, 3], plain, org)],
        ['sendPushToStaff', org => sendPushToStaff(plain, org)],
        ['sendPushToCommand', org => sendPushToCommand(plain, org)],
        ['sendPushToPermission', org => sendPushToPermission('finance:approve', plain, org)],
    ];

    for (const [name, call] of cases) {
        it(`${name} rejects without an organizationId and never reaches notify()`, async () => {
            await expect(call(NO_ORG)).rejects.toThrow(new RegExp(`^${name}: organizationId is required`));
            await expect(call('')).rejects.toThrow(/organizationId is required/);
            expect(h.notify).not.toHaveBeenCalled();
        });
    }

    it('there is no "everyone" wrapper: sendPushToAll is gone, and the module exports exactly the five', () => {
        // An "every member" push is what put the emergency message on Clients' devices.
        expect(Object.keys(pushModule).filter((k) => k.startsWith('sendPush')).sort())
            .toEqual(['sendPushToCommand', 'sendPushToPermission', 'sendPushToRoles', 'sendPushToStaff', 'sendPushToUsers']);
        expect('sendPushToAll' in pushModule).toBe(false);
    });

    it('an empty id list is a no-op AFTER the org check (nothing to write, no query)', async () => {
        await expect(sendPushToUsers([], plain, NO_ORG)).rejects.toThrow(/organizationId is required/);
        await expect(sendPushToRoles([], plain, NO_ORG)).rejects.toThrow(/organizationId is required/);
        await sendPushToUsers([], plain, ORG);
        await sendPushToRoles([], plain, ORG);
        expect(h.notify).not.toHaveBeenCalled();
    });
});

// -----------------------------------------------------------------------------
// The audience shape each wrapper names — resolution itself is notify()'s (resolveAudience)
// -----------------------------------------------------------------------------
describe('push wrappers — `to` per wrapper', () => {
    it('sendPushToUsers → { users }', async () => {
        await sendPushToUsers([4, 5, 6], full, ORG);
        expect(lastNotifyInput().to).toEqual({ users: [4, 5, 6] });
    });
    it('sendPushToRoles → { roles }', async () => {
        await sendPushToRoles([2, 3], full, ORG);
        expect(lastNotifyInput().to).toEqual({ roles: [2, 3] });
    });
    it('sendPushToStaff → { staff: true }', async () => {
        await sendPushToStaff(full, ORG);
        expect(lastNotifyInput().to).toEqual({ staff: true });
    });
    it('sendPushToCommand → { command: true }', async () => {
        await sendPushToCommand(full, ORG);
        expect(lastNotifyInput().to).toEqual({ command: true });
    });
    it('sendPushToPermission → { permission }', async () => {
        await sendPushToPermission('finance:approve', full, ORG);
        expect(lastNotifyInput().to).toEqual({ permission: 'finance:approve' });
    });
    it('the organizationId the wrapper was given is the one notify() gets', async () => {
        await sendPushToStaff(full, 'org-xyz');
        expect(lastNotifyInput().organizationId).toBe('org-xyz');
    });
});

// -----------------------------------------------------------------------------
// The row: spine fields lifted from payload.notice, type from the tag
// -----------------------------------------------------------------------------
describe('push wrappers — the row is built from payload.notice', () => {
    it('lifts kind / category / source / sourceId / link / voice / metadata / excludeUserIds', async () => {
        await sendPushToPermission('finance:approve', full, ORG);
        const input = lastNotifyInput();
        expect(input).toMatchObject({
            kind: 'action',
            category: 'work',
            source: 'finance',
            sourceId: '42',
            link: 'finances',
            voice: 'build',
            metadata: { entryId: 42 },
            excludeUserIds: [7],
            title: 'Deposit awaiting confirmation',
            body: 'A deposit is awaiting confirmation.',
        });
        expect(h.warn).not.toHaveBeenCalled();
    });

    it('type is the push tag', async () => {
        await sendPushToUsers([1], full, ORG);
        expect(lastNotifyInput().type).toBe('finance');
    });

    it('type falls back to data.type, then to "push" — and only a non-empty string counts', async () => {
        await sendPushToUsers([1], { title: 't', body: 'b', data: { type: 'operation' }, notice: { category: 'ops_duty' } }, ORG);
        expect(lastNotifyInput().type).toBe('operation');
        h.notify.mockClear();

        await sendPushToUsers([1], { title: 't', body: 'b', notice: { category: 'ops_duty' } }, ORG);
        expect(lastNotifyInput().type).toBe('push');
        h.notify.mockClear();

        await sendPushToUsers([1], { title: 't', body: 'b', data: { type: 7 }, notice: { category: 'ops_duty' } }, ORG);
        expect(lastNotifyInput().type).toBe('push');
    });

    it('a payload with no notice still writes a row: fyi / about_me / null link / {} metadata', async () => {
        await sendPushToUsers([1], { title: 't', body: 'b', tag: 'x' }, ORG);
        const input = lastNotifyInput();
        expect(input.kind).toBe('fyi');
        expect(input.category).toBe('about_me');
        expect(input.link).toBeNull();
        expect(input.metadata).toEqual({});
        expect(input.source).toBeUndefined();
        expect(input.sourceId).toBeUndefined();
        expect(input.voice).toBeUndefined();
        expect(input.excludeUserIds).toBeUndefined();
    });

    it('a missing notice.category is a regression alarm: log.warn with the type, once, and the row still writes', async () => {
        await sendPushToUsers([1], { title: 't', body: 'b', tag: 'legacy-tag' }, ORG);
        expect(h.warn).toHaveBeenCalledTimes(1);
        expect(h.warn).toHaveBeenCalledWith('push without notice.category', { type: 'legacy-tag' });
        expect(h.notify).toHaveBeenCalledTimes(1);
        h.warn.mockClear();

        // A notice that names a category is the expected path — silent.
        await sendPushToUsers([1], { title: 't', body: 'b', tag: 'x', notice: { category: 'about_me' } }, ORG);
        expect(h.warn).not.toHaveBeenCalled();
    });

    it('a notice link of null stays null (it is not "unset")', async () => {
        await sendPushToUsers([1], { title: 't', body: 'b', notice: { category: 'about_me', link: null } }, ORG);
        expect(lastNotifyInput().link).toBeNull();
    });
});

// -----------------------------------------------------------------------------
// The push leg: transport fields forwarded, `notice` stripped
// -----------------------------------------------------------------------------
describe('push wrappers — the push leg', () => {
    it('forwards tag / icon / requireInteraction / renotify / data on `push`', async () => {
        await sendPushToUsers([1], full, ORG);
        expect(lastNotifyInput().push).toEqual({
            tag: 'finance',
            icon: '/icons/finance.png',
            requireInteraction: true,
            renotify: true,
            data: { type: 'finance', url: '/?view=finances' },
        });
    });

    it('forwards exactly those five: never a TTL, an urgency, device words or a report callback (the EAM\'s alone, set by notify())', async () => {
        await sendPushToUsers([1], full, ORG);
        expect(Object.keys(lastNotifyInput().push).sort()).toEqual(['data', 'icon', 'renotify', 'requireInteraction', 'tag']);
        h.notify.mockClear();
        await sendPushToUsers([1], { ...full, ttlSeconds: 1, urgency: 'high', content: { title: 'x', body: 'y' } } as unknown as PushPayload, ORG);
        expect(Object.keys(lastNotifyInput().push).sort()).toEqual(['data', 'icon', 'renotify', 'requireInteraction', 'tag']);
    });

    it('never forwards `notice` — not on push, not in push.data, not anywhere in the notify() input', async () => {
        await sendPushToUsers([1], full, ORG);
        const input = lastNotifyInput();
        expect(input.push).not.toHaveProperty('notice');
        expect(input.push.data).not.toHaveProperty('notice');
        expect(hasKeyDeep(input, 'notice')).toBe(false);
    });

    it('a notice-only payload (no transport extras) still gets a push object with undefined fields, not `false`', async () => {
        // `push: false` is the bell-only switch — the wrapper never flips it; every wrapper call
        // is a push call by definition.
        await sendPushToUsers([1], { title: 't', body: 'b', notice: { category: 'about_me' } }, ORG);
        const input = lastNotifyInput();
        expect(input.push).not.toBe(false);
        expect(input.push).toEqual({ tag: undefined, icon: undefined, requireInteraction: undefined, renotify: undefined, data: undefined });
    });
});

// -----------------------------------------------------------------------------
// Builders: probed once with a null profile, rendered per recipient inside notify()
// -----------------------------------------------------------------------------
describe('push wrappers — builders', () => {
    const seen: RecipientProfile[] = [];
    const builder: PushPayloadBuilder = (p) => {
        seen.push(p);
        return {
            title: `Op starts (${p.timezone ?? 'UTC'})`,
            body: `for user ${p.userId}`,
            tag: 'op-reminder',
            data: { type: 'operation' },
            notice: { category: 'ops_duty', source: 'operation', sourceId: '9', link: 'operations' },
        };
    };

    beforeEach(() => { seen.length = 0; });

    it('a static payload has NO perRecipient', async () => {
        await sendPushToUsers([1], full, ORG);
        expect(lastNotifyInput().perRecipient).toBeUndefined();
    });

    it('a builder is probed ONCE with the null profile for its static fields', async () => {
        await sendPushToUsers([1, 2, 3], builder, ORG);
        expect(seen).toEqual([{ userId: 0, timezone: null, dateFormat: null }]);
        const input = lastNotifyInput();
        expect(input.type).toBe('op-reminder');
        expect(input.category).toBe('ops_duty');
        expect(input.source).toBe('operation');
        expect(input.sourceId).toBe('9');
        expect(input.link).toBe('operations');
        expect(input.push.tag).toBe('op-reminder');
        expect(input.push.data).toEqual({ type: 'operation' });
    });

    it('a builder becomes perRecipient, which renders title/body with the REAL profile', async () => {
        await sendPushToUsers([1], builder, ORG);
        const input = lastNotifyInput();
        expect(typeof input.perRecipient).toBe('function');
        const rendered = input.perRecipient({ userId: 5, timezone: 'Europe/London', dateFormat: 'dd/MM/yyyy' });
        expect(rendered).toEqual({ title: 'Op starts (Europe/London)', body: 'for user 5' });
        expect(seen[seen.length - 1]).toEqual({ userId: 5, timezone: 'Europe/London', dateFormat: 'dd/MM/yyyy' });
    });

    it('perRecipient returns only title and body — the rendered payload\'s notice/data never travel with it', async () => {
        await sendPushToUsers([1], builder, ORG);
        const rendered = lastNotifyInput().perRecipient({ userId: 5, timezone: null, dateFormat: null });
        expect(Object.keys(rendered).sort()).toEqual(['body', 'title']);
    });
});

// -----------------------------------------------------------------------------
// Failure surfaces to the caller — the wrapper awaits and never swallows
// -----------------------------------------------------------------------------
describe('push wrappers — a notify() failure propagates', () => {
    it('rejects with notify()\'s error so a call site\'s .catch (or a missing one) sees it', async () => {
        h.notify.mockRejectedValueOnce(new Error('notify: an action needs a subject'));
        await expect(sendPushToPermission('qm:manage', full, ORG)).rejects.toThrow(/an action needs a subject/);
    });
});
