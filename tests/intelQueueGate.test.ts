import { describe, it, expect } from 'vitest';
import { SUBSET_REQUIRED_PERMISSION } from '../api/query';
import { INTEL_NAV, intelPagePermitted, visibleSections } from '../lib/moduleNav';
import { permissionSatisfied } from '../lib/permissionImplications';
import type { ViewGateContext } from '../lib/navManifest';

// The review queue showed its load error with a report waiting. The Index draws "Awaiting acceptance" and opens the queue
// for whoever the page is offered to, so a member the screen offered the queue but the server refuses (`intel_queue` reads
// on intel:verify) met a 403 exactly when something waited. The page is offered to exactly the members the server's read
// admits, whatever else they hold.

const ctxOf = (perms: string[]): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: { intel: { enabled: true } }, governmentsEnabled: false,
});
const subsets = (perms: readonly string[]): string[][] => Array.from({ length: 1 << perms.length }, (_, m) => perms.filter((_p, i) => m & (1 << i)));
// What the server's read gate answers this member (api/query.ts: callerHasSubsetPermission is permissionSatisfied).
const serverReads = (perms: string[], subset: string): boolean => permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION[subset]);

describe('the review queue is offered only where its reads answer', () => {
    it('the page, its section and the server agree for every mix of Intelligence permissions', () => {
        for (const perms of subsets(['intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'intel:view:clearance'])) {
            const offered = intelPagePermitted('queue', ctxOf(perms));
            const inHeader = visibleSections(INTEL_NAV, ctxOf(perms)).some((s) => s.key === 'queue');
            expect(offered, perms.join()).toBe(inHeader);
            // Offered implies both reads answer: the list and its count.
            if (offered) {
                expect(serverReads(perms, 'intel_queue'), perms.join()).toBe(true);
                expect(serverReads(perms, 'intel_queue_count'), perms.join()).toBe(true);
            }
            // And a member the read admits who may open Intelligence is offered it.
            if (serverReads(perms, 'intel_queue') && intelPagePermitted('index', ctxOf(perms))) expect(offered, perms.join()).toBe(true);
        }
    });

    // Manage Intelligence includes Verify Intelligence, so a head of Intelligence works the queue unticked.
    it('a head of Intelligence holding intel:manage without intel:verify is offered the queue the server reads them', () => {
        for (const head of [['intel:manage'], ['intel:view', 'intel:create', 'intel:manage']]) {
            expect(serverReads(head, 'intel_queue'), head.join()).toBe(true);
            expect(serverReads(head, 'intel_queue_count'), head.join()).toBe(true);
            expect(intelPagePermitted('queue', ctxOf(head)), head.join()).toBe(true);
            expect(intelPagePermitted('sources', ctxOf(head)), head.join()).toBe(true);
        }
    });

    it('a role with neither intel:manage nor intel:verify is refused the queue and not offered it', () => {
        for (const perms of [['intel:view', 'intel:create'], ['intel:view:clearance'], ['warrant:manage', 'admin:access']]) {
            expect(serverReads(perms, 'intel_queue'), perms.join()).toBe(false);
            expect(intelPagePermitted('queue', ctxOf(perms)), perms.join()).toBe(false);
        }
    });
});
