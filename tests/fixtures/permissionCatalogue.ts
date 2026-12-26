// The permission catalogue, read from source: the names a role can be granted here. Two sources and only these: GLOBAL_PERMISSIONS in
// lib/db/system.ts, which Repair keeps right, and the rows schema.sql puts into `permissions` on a new install. A name counts only where
// it stands as one, never where a comment quotes it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const readText = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

/** `name: '…'` entries of the GLOBAL_PERMISSIONS array literal in lib/db/system.ts, in order. */
export function globalPermissionNames(): string[] {
    const sys = readText('lib/db/system.ts');
    const start = sys.indexOf('const GLOBAL_PERMISSIONS');
    if (start === -1) throw new Error('GLOBAL_PERMISSIONS not found in lib/db/system.ts');
    const end = sys.indexOf('\n];', start);
    if (end === -1) throw new Error('GLOBAL_PERMISSIONS has no closing `];`');
    const block = sys.slice(start, end).split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
    return [...block.matchAll(/\bname:\s*'([^']+)'/g)].map((m) => m[1]);
}

/** Names schema.sql gives a new install. */
export function migrationPermissionNames(): string[] {
    const sql = readText('schema.sql').replace(/--[^\n]*/g, '');
    const out: string[] = [];
    for (const stmt of sql.matchAll(/insert\s+into\s+(?:public\.)?"?permissions"?\s*\([^)]*\)\s*values([\s\S]*?);/gi)) {
        for (const t of stmt[1].matchAll(/\(\s*'([^']+)'\s*,/g)) out.push(t[1]);
    }
    if (out.length === 0) throw new Error('schema.sql names no permission');
    return out;
}

/** Every name a role can hold. */
export function permissionCatalogue(): Set<string> {
    return new Set([...globalPermissionNames(), ...migrationPermissionNames()]);
}
