import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORDINARY, RETIRED, SENSITIVE } from '../lib/orgImport/rights';
import * as lists from '../lib/orgImport/rulings';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';

// import.sql carries the lists of lib/orgImport in it. The database and the server have to read the same ones.
const text = (name: string) => readFileSync(join(process.cwd(), name), 'utf8').replace(/\r\n/g, '\n');
const sql = text('import.sql'), schema = text('schema.sql');
const inside = JSON.parse(sql.split('$rulings$')[1]) as Record<string, unknown>;

describe('import.sql', () => {
    it('holds the lists of lib/orgImport as they are now', () => {
        expect(inside).toEqual(JSON.parse(JSON.stringify({
            tables: Object.entries(lists.TABLES).map(([t, r]) => ({ t, ...r })), links: lists.LINKS, loose: lists.LOOSE_LINKS, lists: lists.LISTS, trees: lists.TREES, guarded: lists.GUARDED,
            settings: lists.SETTINGS, pictures: lists.PICTURES, modules: lists.MODULES, new: lists.NEW_SERVER, discord: lists.DISCORD_IDS, sensitive: SENSITIVE, ordinary: ORDINARY, retired: RETIRED, client: CLIENT_DEFAULT_PERMS,
        })));
    });

    it('holds the limits the server is told', () => {
        const { rows, bytes, days, openHours } = lists.LIMITS;
        for (const part of [`> ${rows} THEN`, `> ${bytes} OR`, `v_days > ${days}`, `make_interval(hours => ${openHours})`, `${rows.toLocaleString('en')} records and ${bytes / 1e6} MB`]) expect(sql).toContain(part);
    });

    it('fits in one paste of the SQL editor', () => { expect(Buffer.byteLength(sql)).toBeLessThan(0.9 * 1024 * 1024); });

    it('takes a server that keeps its own state for alliances for new, and one with an ally or a request for one in use', () => {
        const may = Object.values(lists.NEW_SERVER).join(' ').split(' ');
        expect(lists.NEW_SERVER.kept.split(' ')).toContain('myrsi_ally_state');
        // What a look around by the first Admin leaves goes; the bot of this server's own Discord stays
        for (const t of ['rank_mappings', 'comms_log', 'comms_log_sessions', 'comms_voice_leases', 'comms_discord_voice', 'bot_interaction_claims', 'duty_shifts', 'duty_elements', 'duty_element_members', 'release_notices']) expect(lists.NEW_SERVER.cleared.split(' ')).toContain(t);
        for (const t of ['synced_discord_roles', 'comms_discord_links']) expect(lists.NEW_SERVER.kept.split(' ')).toContain(t);
        for (const t of ['service_requests', 'hr_applications', 'access_asks', 'comms_nets', 'duty_watches', 'treasury_accounts', 'alliance_peers', 'alliance_peer_notes', 'myrsi_ally_marks', 'myrsi_ally_messages', 'mirrored_operations']) expect(may).not.toContain(t);
        expect(may.filter((t) => !schema.includes(`CREATE TABLE ${t} (`))).toEqual([]);
    });

    it('says of every right of a new database whether a Member may bring it', () => {
        const rows = /INSERT INTO (?:public\.)?permissions \([^)]*\)[\s\S]*?;\n/.exec(schema)?.[0] ?? '';
        const names = [...new Set([...rows.matchAll(/'([a-z_]+:[a-z_:]+)'/g)].map((m) => m[1]))];
        expect(names.length).toBeGreaterThan(100);
        const said = new Set<string>([...ORDINARY, ...SENSITIVE, ...RETIRED]);
        expect(names.filter((n) => !said.has(n))).toEqual([]);
        expect(ORDINARY.filter((n) => (SENSITIVE as readonly string[]).includes(n))).toEqual([]);
    });
});
