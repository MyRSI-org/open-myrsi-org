import { describe, it, expect } from 'vitest';
import {
    ORG_TOPIC_PATTERN,
    orgChannelTopic,
    isWellFormedOrgTopic,
} from '../lib/realtimeChannels';

// The org's two live topics, named in one place.

const ORG = '0b5e8c1a-4d2f-4a6b-9c3d-7e8f9a0b1c2d';

describe('orgChannelTopic', () => {
    it('builds the base and staff topics for an org id', () => {
        expect(orgChannelTopic('base', ORG)).toBe(`db-changes-${ORG}`);
        expect(orgChannelTopic('staff', ORG)).toBe(`db-staff-${ORG}`);
    });

    it('builds a topic for any non-empty id (the test fixtures use org-1)', () => {
        expect(orgChannelTopic('base', 'org-1')).toBe('db-changes-org-1');
        expect(orgChannelTopic('staff', 'org-a')).toBe('db-staff-org-a');
    });

    it('gives null for an empty or missing id, never db-changes- or db-changes-undefined', () => {
        expect(orgChannelTopic('base', '')).toBeNull();
        expect(orgChannelTopic('staff', '')).toBeNull();
        expect(orgChannelTopic('base', null)).toBeNull();
        expect(orgChannelTopic('staff', undefined)).toBeNull();
        expect(orgChannelTopic('base', 42 as unknown as string)).toBeNull();
    });

    it('gives null for a kind that is not one of the two', () => {
        expect(orgChannelTopic('op-board' as unknown as 'base', ORG)).toBeNull();
    });
});

describe('isWellFormedOrgTopic', () => {
    it('admits both topics of a lowercase uuid', () => {
        expect(isWellFormedOrgTopic(`db-changes-${ORG}`)).toBe(true);
        expect(isWellFormedOrgTopic(`db-staff-${ORG}`)).toBe(true);
        expect(isWellFormedOrgTopic(orgChannelTopic('base', ORG))).toBe(true);
    });

    it('refuses every near miss the proof refuses', () => {
        const misses = [
            `db-changes-${ORG}x`, `db-staff-${ORG}x`, `x-db-changes-${ORG}`, `db-changes-${ORG}\n`, ` db-changes-${ORG}`,
            'db-changes-', 'db-staff-', 'db-changes-org-1', `DB-CHANGES-${ORG}`, `db-changes-${ORG.toUpperCase()}`,
            `db-other-${ORG}`, `db-changes-${ORG.replace(/-/g, '')}`, `db-changes-${ORG.slice(0, -1)}g`,
            'op-board:x', 'd14110-probe-x', '', null, undefined, 1,
        ];
        for (const name of misses) expect(isWellFormedOrgTopic(name), String(name)).toBe(false);
    });

    it('is the exact regex source the policy carries', () => {
        expect(ORG_TOPIC_PATTERN).toBe('^db-(changes|staff)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
    });
});
