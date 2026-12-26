// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
    ME_TABS, RECORD_TABS, formatAddress, meTabOf, meTabOfRecord, meTabOpening, parseAddress, recordTabOf, type Address,
} from '../lib/addressable';

// =============================================================================
// The record's tab in the address
// =============================================================================
// Your own record is `?view=me&tab=…` (Overview, Service, Awards, Profile, Learning, Settings); another member's is
// `?view=member-record&member=<id>&tab=…`; the console's record page `?view=admin&page=people.members&item=<id>&tab=…`.
// `record` IS Overview, so every link written before the tabs (`?view=me`, `?view=me&tab=record`, `openMe('record')`,
// the bell) still lands on it; `overview` is read as `record`; Overview is never written; an unknown word is dropped.

const round = (a: Address) => parseAddress(formatAddress('/', a).replace(/^\/\??/, ''));

describe('your own record', () => {
    it('the tabs, in order, with record (Overview) first', () => {
        expect(ME_TABS).toEqual(['record', 'service', 'awards', 'requests', 'profile', 'learning', 'settings']);
    });

    it('every tab round-trips; Overview is the bare address, whether it was written record or overview', () => {
        for (const tab of ME_TABS) expect(round({ view: 'me', tab })).toEqual(tab === 'record' ? { view: 'me' } : { view: 'me', tab });
        expect(formatAddress('/', { view: 'me', tab: 'record' })).toBe('/?view=me');
        expect(parseAddress('?view=me&tab=record')).toEqual({ view: 'me', tab: 'record' });
        expect(parseAddress('?view=me&tab=overview')).toEqual({ view: 'me', tab: 'record' });
        expect(meTabOpening(parseAddress('?view=me').tab, true)).toBe('record');
    });

    it('an unknown word is dropped and opens Overview; Learning shut opens Overview', () => {
        for (const bad of ['bogus', 'Service', 'manage', 'service%00', '']) expect(parseAddress(`?view=me&tab=${bad}`)).toEqual({ view: 'me' });
        expect(meTabOf('manage')).toBeUndefined();
        expect(meTabOpening('learning', false)).toBe('record');
        expect(meTabOpening('awards', false)).toBe('awards');
    });
});

describe('another member\'s record', () => {
    it('the tabs a member record reads, Manage last', () => {
        expect(RECORD_TABS).toEqual(['record', 'service', 'awards', 'profile', 'manage']);
        expect(recordTabOf('overview')).toBe('record');
        expect(recordTabOf('manage')).toBe('manage');
        expect(recordTabOf('Manage')).toBeUndefined();
        expect(recordTabOf('settings')).toBeUndefined();
    });

    it('rides beside the member, round-trips, and Overview is never written', () => {
        for (const recordTab of RECORD_TABS) {
            const a: Address = { entity: { kind: 'member', id: '42' }, recordTab };
            const written = formatAddress('/', a);
            expect(written).toBe(recordTab === 'record' ? '/?view=member-record&member=42' : `/?view=member-record&member=42&tab=${recordTab}`);
            const back = parseAddress(written.slice(1));
            expect(back.entity).toEqual({ kind: 'member', id: '42' });
            expect(back.recordTab).toBe(recordTab === 'record' ? undefined : recordTab);
        }
        expect(parseAddress('?view=member-record&member=42&tab=overview').recordTab).toBe('record');
        expect(parseAddress('?view=member-record&member=42&tab=learning').recordTab).toBeUndefined();
    });
});

describe('the console\'s record page', () => {
    it('carries the tab only on People › Members with a member item', () => {
        const a: Address = { view: 'admin', page: 'people.members', item: '42', recordTab: 'service' };
        expect(formatAddress('/', a)).toBe('/?view=admin&page=people.members&item=42&tab=service');
        expect(parseAddress('?view=admin&page=people.members&item=42&tab=awards')).toEqual({ view: 'admin', page: 'people.members', item: '42', recordTab: 'awards' });
        expect(parseAddress('?view=admin&page=people.members&item=42&tab=overview').recordTab).toBe('record');
        // No member, another page or an item that is not a member: no tab, read or written.
        expect(parseAddress('?view=admin&page=people.members&tab=service').recordTab).toBeUndefined();
        expect(parseAddress('?view=admin&page=people.clients&item=42&tab=service').recordTab).toBeUndefined();
        expect(parseAddress('?view=admin&page=people.members&item=ban-42&tab=service').recordTab).toBeUndefined();
        expect(formatAddress('/', { view: 'admin', page: 'people.clients', item: '42', recordTab: 'service' })).toBe('/?view=admin&page=people.clients&item=42');
        expect(formatAddress('/', { view: 'admin', page: 'people.members', item: '42', recordTab: 'record' })).toBe('/?view=admin&page=people.members&item=42');
    });

    it('a tab is never read or written for a view that has none', () => {
        expect(parseAddress('?view=roster&tab=service')).toEqual({ view: 'roster' });
        expect(formatAddress('/', { view: 'roster', recordTab: 'service' })).toBe('/?view=roster');
    });
});

describe('Manage on your own record', () => {
    it('your own record has no Manage: a record tab of manage opens your surface on Overview; the others ride as they are', () => {
        expect(meTabOfRecord('manage')).toBe('record');
        for (const t of RECORD_TABS.filter((x) => x !== 'manage')) expect(meTabOfRecord(t)).toBe(t);
        expect(parseAddress('?view=admin&page=people.members&item=42&tab=manage').recordTab).toBe('manage');
    });
});
