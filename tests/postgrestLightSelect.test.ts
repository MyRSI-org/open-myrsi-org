/**
 * lib/postgrestLightSelect.ts must type every select string exactly as postgrest-js does for an untyped client.
 * The assertions are compile-time (checked by `npm run typecheck`, which includes tests/): a postgrest-js or
 * TypeScript upgrade that changes the untyped row shape fails here, not silently in a reader.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { UnstableGetResult } from '@supabase/postgrest-js';
import type { LightSelectRow } from '../lib/postgrestLightSelect';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Postgrest<Q extends string> = UnstableGetResult<any, Record<string, unknown>, 't', unknown, Q, any>;
type Same<Q extends string> = Equal<LightSelectRow<Q>, Postgrest<Q>>;
const same = <Q extends string>(_q: Q, ok: Same<Q>): boolean => ok;
/** postgrest-js's ParserError is `{ error: true } & Message`; it is not exported, so match its shape. */
type IsParserError<T> = T extends { error: true } ? true : false;
const parserError = <Q extends string>(_q: Q, ok: IsParserError<LightSelectRow<Q>>): boolean => ok;
const rowIs = <Q extends string, R>(_q: Q, _row: R, ok: Equal<LightSelectRow<Q>, R>): boolean => ok;

describe('light select rows match postgrest-js (untyped client)', () => {
    it('types each shape of select string identically', () => {
        const checks = [
            same('id', true),
            same('id, name, avatar_url', true),
            same('\n    id,\n    organization_id,\n    name\n', true),
            same('id, label:name', true),
            same('organization_id, key, guild_id:value->>guildId, url:value->>url', true),
            same('value->>channelName', true),
            same('organization_id, enabled:value->enabled', true),
            same('id, owner:users!operations_owner_id_fkey(id, name, avatar_url)', true),
            same('id, position:personnel_positions!inner(advertise)', true),
            same('id, unit:units(id, name), marks:operation_limiting_markers(marker:security_limiting_markers(id, name))', true),
            same('id, rank:ranks(name, icon_url), role_id', true),
            // handed to postgrest-js unchanged: casts, star, spreads, aggregates, and malformed strings
            same('id::text, name', true),
            same('*', true),
            same('id, ...units(name)', true),
            same('count()', true),
            same('id, name(', true),
            same('id,, name', true),
            same('id name', true),
        ];
        expect(checks.every(Boolean)).toBe(true);
    });

    it('types a count as a number, as postgrest-js does', () => {
        const checks = [
            same('count', true),
            same('users(count)', true),
            same('x:users(count)', true),
            same('id, users!inner(count)', true),
            rowIs('count', {} as { count: number }, true),
            rowIs('users(count)', {} as { users: { count: number }[] }, true),
        ];
        expect(checks.every(Boolean)).toBe(true);
    });

    it('gives a malformed alias postgrest-js ParserError, never a row', () => {
        const checks = [
            same('a:b!c', true),
            same('a:b!inner', true),
            same('a:b!c!d', true),
            same('id, a:b!c, d', true),
            same('a:b:c', true),
            same('a:b:c(d)', true),
            parserError('a:b!c', true),
            parserError('a:b!inner', true),
            parserError('a:b:c', true),
            parserError('a:b:c(d)', true),
        ];
        expect(checks.every(Boolean)).toBe(true);
    });

    it('gives every name postgrest-js cannot read its ParserError, never a row', () => {
        // Each was a row on the light path while postgrest-js gave a ParserError (review of 1b6f4075): a bad json
        // path after an alias, a non-ASCII name, a bad embed head or hint, `\r` (not postgrest-js whitespace), and
        // `count` as a column or an embed table.
        const checks = [
            same('x:a-b', true), same('x:a>b', true), same('x:a->', true), same('x:->a', true), same('x:a->>', true),
            same('x:a-->b', true), same('x:a->b-c', true),
            same('naïve', true), same('x:naïve', true), same('id, naïve', true),
            same('b!(e)', true), same('a:b!(e)', true), same('b!c!d(e)', true), same('b!c d(e)', true), same('b!c-d(e)', true),
            same('a:b!c-d(e)', true), same('a:b-c(d)', true), same('a:b c(d)', true), same('a:é(d)', true),
            same('id,\rname', true), same('id\r', true),
            same('count(id)', true), same('x:count(id)', true), same('a:count(b)', true), same('count!inner(id)', true),
            same('count->a', true), same('x:count->a', true),
            // postgrest-js reads `!inner` / `!left` as a prefix, so a hint starting with either is its error too
            same('b!inner!inner(e)', true), same('b!innerfk(e)', true), same('b!leftfk(e)', true), same('b!h!left(e)', true),
            same('b!h!innerx(e)', true), same('a->->b', true), same('a->>b->>c', true), same('a( )', true),
            parserError('x:a->', true), parserError('naïve', true), parserError('b!(e)', true), parserError('a:b-c(d)', true),
            parserError('id\r', true), parserError('count(id)', true), parserError('x:count->a', true), parserError('b!innerfk(e)', true),
        ];
        expect(checks.every(Boolean)).toBe(true);
    });

    it('still types the well-formed neighbours of those strings identically', () => {
        const checks = [
            same('b!inner(e)', true), same('b!h!inner(e)', true), same('b!left(e)', true), same('a: b!h !inner(c)', true),
            same('a->b->>c', true), same('x:a->b->>c', true), same('a->count', true), same('count:a', true),
            same('count:a(b)', true), same('x:count', true), same('a : b', true), same('a:b ( c )', true), same('_x', true),
            same('1', true), same('a(b), c(d(e(f)))', true), same('a:b!h(c:d->>e, f)', true),
            rowIs('x:a->b->>c', {} as { x: string }, true),
        ];
        expect(checks.every(Boolean)).toBe(true);
    });

    it('differs from postgrest-js on a result key repeated with different types (no select in the code repeats one)', () => {
        // Postgrest-js intersects the two types under one key. The second argument is checked at compile
        // time: `false` means the two types differ.
        expect(same('id, owner:users!fk(id), owner:users!fk2(name)', false)).toBe(false);
        expect(same('x->a, y->>a', false)).toBe(false);
        expect(rowIs('id, owner:users!fk(id), owner:users!fk2(name)', {} as { id: any; owner: { id: any }[] | { name: any }[] }, true)).toBe(true);
    });

    it('is pinned to the postgrest-js version the light overloads were copied from', () => {
        const { version } = JSON.parse(readFileSync(path.join(process.cwd(), 'node_modules/@supabase/postgrest-js/package.json'), 'utf8')) as { version: string };
        expect(
            version,
            'postgrest-js changed under lib/postgrestLightSelect.ts: re-copy the two `select` signatures, run `node scripts/postgrestLightParity.mjs`, then move this pin (docs/contracts/build-heap.md)',
        ).toBe('2.120.0');
    });
});
