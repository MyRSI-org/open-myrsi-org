import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MEMBER_VISIBLE_SETTING_KEYS, SERVER_ONLY_SETTING_KEYS } from '../lib/settingsKeys';
import { ENCRYPTED_SETTINGS_KEYS } from '../lib/crypto';
import { UEX_KEY_SETTING } from '../lib/uexKey';

// Every writer of the org `settings` table, and the keys each may write, reviewed. A new writer, a new write in a listed
// writer, or a write of a key its writer is not listed for is red until someone reviews it here and places the key in
// lib/settingsKeys.ts: a member's answer carries MEMBER_VISIBLE_SETTING_KEYS alone, so an unplaced key is dropped from
// every member's answer by default (tests/settingsMemberAllowlist.test.ts), and this list is where the decision is made.
// The portal's two writers also refuse an unknown key at run time (org:update_setting, platform:update_setting).

type Writer = { sites: number; keys: readonly string[]; dynamic?: string };
const WRITERS: Record<string, Writer> = {
    // The Admin role's keys: the UEX key by name, the others' removal by a key of its own list. The other services save through lib/db/system.ts.
    'lib/connectionKeys.ts': { sites: 3, keys: ['uexKey', 'aiConfig'], dynamic: 'a removal, keyed by its own list of services' },
    'lib/link/store.ts': { sites: 2, keys: ['allianceSelfProfile', 'allianceLocalPairingCode'], dynamic: 'our card and the open pairing code, by their constants in lib/link/partners.ts' },
    'api/actions/auth.ts': { sites: 4, keys: ['admin_setup_code'] },
    // This edition's own: the first start, the licence page, and the keys an admin saves.
    'lib/firstBoot.ts': { sites: 2, keys: ['admin_setup_code'], dynamic: 'the setup code, by its constant' },
    'lib/savedKeys.ts': { sites: 1, keys: ['allianceLocalPairingCode', 'myrsiLinkKey'], dynamic: 'the pairing code and the key for myrsi.org, sealed again under a changed key, in place' },
    'lib/myrsiLink/store.ts': { sites: 3, keys: ['myrsiLinkKey', 'myrsiLink'], dynamic: 'the connection to myrsi.org and its key, by their constants' },
    'lib/setup/firstStart.ts': { sites: 1, keys: ['first_start'] },
    'lib/upgradeNotes.ts': { sites: 1, keys: ['upgrade_notes_seen'] },
    'lib/setup/licence.ts': { sites: 2, keys: ['licence_accepted'], dynamic: 'the licence answer, by its constant' },
    'lib/setup/motionVoters.ts': { sites: 1, keys: ['upgrade_notes'] },
    // Our face's step down writes the page's Listed switch through lib/db/brandIdentity.ts (no site of its own). The revision
    // compare-and-set (writeSettingsBlobAtRev: the key is its RevisedKey argument), the first-use move record.
    'lib/db/brandIdentity.ts': { sites: 3, keys: ['brandingConfig', 'publicPageConfig', 'brandingMove'], dynamic: 'writeSettingsBlobAtRev, keyed by its RevisedKey argument' },
    'lib/db/financeBooks.ts': { sites: 2, keys: ['financesConfig'] }, // Insert when absent, else update while rev is unchanged
    'lib/db/fleetInsurance.ts': { sites: 1, keys: ['fleetConfig'] },
    'lib/db/ops.ts': { sites: 2, keys: ['operationsConfig'] }, // the save: insert when absent, else update while rev is unchanged
    // People › Onboarding and cases' recusal scope, on hr_settings.version (hr:update_settings).
    'lib/db/peopleOpsSetup.ts': { sites: 1, keys: ['peopleOpsRecusal'] },
    'lib/db/secretRotation.ts': { sites: 1, keys: ENCRYPTED_SETTINGS_KEYS, dynamic: 're-encrypts each ENCRYPTED_SETTINGS_KEYS row in place' },
    // Repair structure's branding reset writes through lib/db/brandIdentity.ts: the seed rows alone here.
    'lib/db/seeder.ts': { sites: 1, keys: ['brandingConfig', 'discordConfig', 'systemConfig'], dynamic: 'the seed rows (defaultSettings)' },
    'lib/db/system.ts': {
        // The Government switch save inserts when absent, else updates while rev is unchanged. The branding and public page saves
        // write through lib/db/brandIdentity.ts.
        sites: 18,
        keys: ['discordConfig', 'heroCardConfig', 'openGraphConfig', 'themeConfig', 'setupState', 'radioConfig',
            'starCommsConfig', 'wikiHomeConfig', 'aiConfig', 'geminiKey', 'hrConfig', 'governmentsConfig',
            'intelSharingConfig', 'systemConfig', 'system_broadcast'],
    },
    // The branding move (the uplift step); the page's blob and the move record by the revision, the clients' invite cleared
    // by compare-and-set on its whole value.
    'lib/db/uplift/steps/brandingOneHome.ts': { sites: 3, keys: ['publicPageConfig', 'heroCardConfig', 'brandingMove'], dynamic: 'writeAtRev, keyed by its key argument' },
};

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function serverFiles(): string[] {
    const out: string[] = [];
    const walk = (rel: string) => {
        for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
            const next = `${rel}/${e.name}`;
            if (e.isDirectory()) walk(next);
            else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(next);
        }
    };
    walk('api');
    walk('lib');
    out.push('server.ts');
    return out;
}

/** Each write statement on the `settings` table (upsert, insert, update, delete) in a file, with the keys it names. */
function writeSites(src: string): Array<{ keys: string[]; named: boolean }> {
    const sites: Array<{ keys: string[]; named: boolean }> = [];
    const re = /from\(\s*'settings'\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
        const end = src.indexOf(';', m.index);
        const stmt = src.slice(m.index, end === -1 ? undefined : end);
        if (!/\.(upsert|insert|update|delete)\(/.test(stmt)) continue;
        const keys: string[] = [];
        for (const k of stmt.matchAll(/\bkey: '(\w+)'|\.eq\(\s*'key',\s*'(\w+)'\s*\)/g)) keys.push(k[1] ?? k[2]);
        for (const k of stmt.matchAll(/\bkey: ([A-Z][A-Z0-9_]*)\b/g)) {
            if (k[1] === 'UEX_KEY_SETTING') { keys.push(UEX_KEY_SETTING); continue; }
            const decl = new RegExp(`const ${k[1]}\\b[^=]*= '(\\w+)'`).exec(src);
            keys.push(decl ? decl[1] : `<unresolved ${k[1]}>`);
        }
        sites.push({ keys, named: keys.length > 0 });
    }
    return sites;
}

const found = new Map<string, ReturnType<typeof writeSites>>();
for (const f of serverFiles()) {
    const sites = writeSites(read(f));
    if (sites.length > 0) found.set(f, sites);
}

describe('every writer of the settings table writes only its reviewed keys', () => {
    it('the writers are exactly the reviewed list', () => {
        expect([...found.keys()].sort()).toEqual(Object.keys(WRITERS).sort());
    });

    it('each writer has exactly its reviewed number of writes (a new one is reviewed here first)', () => {
        for (const [file, w] of Object.entries(WRITERS)) expect(found.get(file)?.length ?? 0, file).toBe(w.sites);
    });

    it('each write names only keys its writer is listed for; a write naming none is a reviewed dynamic writer', () => {
        for (const [file, sites] of found) {
            const w = WRITERS[file];
            for (const s of sites) {
                for (const k of s.keys) expect(w?.keys, `${file} writes "${k}"`).toContain(k);
                if (!s.named) expect(w?.dynamic, `${file}: a settings write that names no key`).toBeTruthy();
            }
        }
    });

    it('every key a writer may write is placed: member-visible or server-only, never both', () => {
        const visible = new Set(MEMBER_VISIBLE_SETTING_KEYS);
        const serverOnly = new Set(SERVER_ONLY_SETTING_KEYS);
        for (const k of visible) expect(serverOnly.has(k), k).toBe(false);
        for (const w of Object.values(WRITERS)) {
            for (const k of w.keys) expect(visible.has(k) || serverOnly.has(k), `"${k}" is not placed in lib/settingsKeys.ts`).toBe(true);
        }
    });

    it('every member-visible key has a writer (the list never names a key nothing writes)', () => {
        const written = new Set(Object.values(WRITERS).flatMap((w) => [...w.keys]));
        for (const k of MEMBER_VISIBLE_SETTING_KEYS) expect(written.has(k), k).toBe(true);
    });
});
