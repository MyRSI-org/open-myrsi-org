// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { CATEGORY_DEFAULTS, MUTABLE_CATEGORIES, effectivePush } from '../lib/notificationPrefs';
import { pushOn, type StoredPrefs } from '../lib/db/notificationPrefs';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { RELEASE_KEY } from '../lib/version';
import { meTabOpening, parseAddress } from '../lib/addressable';
import { makeRowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The vision rule: the quieter defaults, the screen that turns them back on and the line that says so land in ONE merge. A
// switch left NULL reads 29f's drawn default on every path that decides a push (the pure words and the server's pushOn),
// and while any kind reads off by default, this release's uplift carries the line to every member that opens What reaches
// me. Undo the defaults, or drop the line, and this turns red.
// =============================================================================

const unset = (userId: number): StoredPrefs => ({
    user_id: userId,
    push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null,
    discord_work: null, discord_about_me: null, discord_ops_duty: null, discord_org_business: null, discord_trade: null,
    quiet_start: null, quiet_end: null,
    discord_dm_channel_id: null, discord_failed_at: null,
});

describe('NULL reads the drawn defaults', () => {
    it('push on for work, about me, operations and duty; off for org business and trade: NULL, absent and no row alike', () => {
        const drawn = { work: true, about_me: true, ops_duty: true, org_business: false, trade: false } as const;
        for (const c of MUTABLE_CATEGORIES) {
            expect(CATEGORY_DEFAULTS[c].push, c).toBe(drawn[c]);
            expect(effectivePush(null, c), c).toBe(drawn[c]);
            expect(effectivePush(undefined, c), c).toBe(drawn[c]);
            expect(pushOn(unset(1), c), `${c}: a row of NULLs`).toBe(drawn[c]);
            expect(pushOn(undefined, c), `${c}: no row`).toBe(drawn[c]);
        }
    });

    it('a stored choice still wins either way (turning a quiet kind back on is honoured)', () => {
        expect(pushOn({ ...unset(1), push_trade: true }, 'trade')).toBe(true);
        expect(pushOn({ ...unset(1), push_work: false }, 'work')).toBe(false);
    });
});

describe('the line lands in the same tree as the defaults', () => {
    it('while any kind is quiet by default, this release carries one line to every member that opens What reaches me', async () => {
        const quiet = MUTABLE_CATEGORIES.filter((c) => !CATEGORY_DEFAULTS[c].push);
        expect(quiet.length, 'vacuity: the drawn defaults are quieter for some kind').toBeGreaterThan(0);
        const steps = UPLIFT_STEPS.filter((s) => s.release === RELEASE_KEY && s.id === 'notification_settings.v16');
        expect(steps).toHaveLength(1);
        const store = makeRowStore({});
        const out = await steps[0].plan({
            org: { id: '00000000-0000-4000-8000-0000000000f6', slug: 'org', name: 'Org', suspended: false },
            db: guardDb(store.client, 'read', 'prefsDefaultsLand'),
        });
        expect(out.notices).toHaveLength(1);
        const [line] = out.notices;
        expect(line.audiencePermission).toBeNull();
        const address = parseAddress(String(line.link));
        expect(address).toMatchObject({ view: 'me', tab: 'settings' });
        // The me surface opens on that tab for every member (Settings needs no gate).
        expect(meTabOpening(address.tab, false)).toBe('settings');
    });
});
