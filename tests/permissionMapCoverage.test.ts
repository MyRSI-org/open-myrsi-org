import { describe, it, expect } from 'vitest';
import {
    actions,
    fullPermissionMap,
    PUBLIC_ACTIONS,
    PROTECTED_PREFIXES,
    validatePermissionMap,
    CLIENT_DENIED_ACTIONS,
    CLIENT_DENIED_NAMESPACES,
} from '../api/services';

describe('permission map coverage', () => {
    it('every protected, non-public action has a permission entry', () => {
        const missing = Object.keys(actions).filter(a =>
            !PUBLIC_ACTIONS.includes(a) &&
            PROTECTED_PREFIXES.some(p => a.startsWith(p)) &&
            !(a in fullPermissionMap)
        );
        expect(missing, `Actions missing fullPermissionMap entry: ${missing.join(', ')}`).toEqual([]);
    });

    it('no stale entries in fullPermissionMap (every entry maps to a real action)', () => {
        const stale = Object.keys(fullPermissionMap).filter(k => !(k in actions));
        expect(stale, `Stale fullPermissionMap entries (action not registered): ${stale.join(', ')}`).toEqual([]);
    });

    it('the roles editor is gated on admin:config:roles, reads and write alike', () => {
        // The reads name members; they must sit on the same permission as the edit itself.
        for (const action of [
            'admin:get_role_details', 'admin:get_roles_overview', 'admin:preview_role_permissions',
            'admin:test_role_change', 'admin:update_role_permissions', 'admin:delete_role',
        ]) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('admin:config:roles');
        }
    });

    it('the haul read and members\' supply are registered, each twin on its own store\'s permission', () => {
        expect(fullPermissionMap['warehouse:get_haul']).toBe('warehouse:manage');
        expect('warehouse:get_haul' in actions).toBe(true);
        for (const [ns, manage, request] of [['qm', 'qm:manage', 'qm:request'], ['warehouse', 'warehouse:manage', 'warehouse:request']] as const) {
            for (const verb of ['ask_supply', 'close_supply', 'receive_supply', 'decline_supply_offer']) {
                expect(`${ns}:${verb}` in actions, verb).toBe(true);
                expect(fullPermissionMap[`${ns}:${verb}`], verb).toBe(manage);
            }
            for (const verb of ['offer_supply', 'withdraw_supply_offer']) {
                expect(`${ns}:${verb}` in actions, verb).toBe(true);
                expect(fullPermissionMap[`${ns}:${verb}`], verb).toBe(request);
            }
        }
    });

    it('the places actions are registered and sit on org:places:manage', () => {
        for (const action of ['org:places:create', 'org:places:update', 'org:places:archive', 'org:places:restore']) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('org:places:manage');
        }
    });

    it('the org listing actions are registered and sit on marketplace:sell_as_org', () => {
        for (const action of ['marketplace:create_org_listing', 'marketplace:update_org_listing']) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('marketplace:sell_as_org');
        }
    });

    it('the hull-booking actions are registered and sit on fleet:manage_own', () => {
        for (const action of ['fleet:book', 'fleet:cancel_booking', 'fleet:release_booking']) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('fleet:manage_own');
        }
    });

    it('the treasury spine actions are registered, under finance:, on their permissions', () => {
        // Settling needs treasury authority: the preview names payees and amounts, so it sits
        // on the write's permission. Marking a receivable paid is a desk verb (approve).
        for (const [action, perm] of [
            ['finance:preview_settlement', 'finance:manage'],
            ['finance:settle_operation', 'finance:manage'],
            ['finance:transfer', 'finance:manage'],
            ['finance:mark_receivable_paid', 'finance:approve'],
            ['finance:withdraw_receivable', 'finance:manage'],
            // The caller's own waiting request: the writer refuses any other row (tests/financeWithdrawOwn.test.ts).
            ['finance:withdraw_entry', 'user:manage:self'],
        ] as const) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe(perm);
        }
        // No money writer is an operation action (the op-owner bypass reaches operation:* only).
        const opMoney = Object.keys(fullPermissionMap).filter(a => a.startsWith('operation:') && /settle/.test(a));
        expect(opMoney).toEqual([]);
    });

    it('the comms actions are registered and sit on comms:manage (radio:manage its alias), as do the legacy channel aliases; the board on request:dispatch', () => {
        for (const action of [
            'comms:create_net', 'comms:update_net', 'comms:reorder_nets', 'comms:delete_net', 'comms:set_net_access', 'comms:move',
            'comms:call_reach', 'comms:call',
            'admin:add_radio_channel', 'admin:update_radio_channel', 'admin:delete_radio_channel',
        ]) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('comms:manage');
        }
        expect(fullPermissionMap['comms:board']).toBe('request:dispatch');
        for (const action of ['radio:lease', 'radio:lease_end', 'radio:set_listen', 'radio:answer_move']) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe('user:manage:self');
        }
        expect(PROTECTED_PREFIXES).toContain('comms:');
    });

    it('the Justice actions are registered: the mode on gov:admin, referral on user:manage:self (decided in the db layer)', () => {
        for (const [action, perm] of [
            ['gov:set_justice_mode', 'gov:admin'],
            ['gov:preview_case', 'user:manage:self'],
            ['gov:refer_case', 'user:manage:self'],
        ] as const) {
            expect(action in actions, `${action} is not a registered action`).toBe(true);
            expect(fullPermissionMap[action], action).toBe(perm);
        }
        expect(PROTECTED_PREFIXES).toContain('gov:');
    });

    it("The link editor's picker reads the catalogue on the editors' own permission", () => {
        expect(fullPermissionMap['admin:list_tool_audiences']).toBe('admin:config:tools');
    });

    it('validatePermissionMap() returns empty missing + stale lists', () => {
        const result = validatePermissionMap();
        expect(result.missing).toEqual([]);
        expect(result.stale).toEqual([]);
    });
});

describe("The org's answer is support:triage, never a Client's; going direct is the reporter's", () => {
    const TRIAGE = ['support:triage_move', 'support:triage_answer', 'support:triage_merge', 'support:triage_decline'];
    it('each triage write sits on support:triage, has its handler and is refused to the Client role id by name', () => {
        for (const a of TRIAGE) {
            expect(fullPermissionMap[a], a).toBe('support:triage');
            expect(actions).toHaveProperty([a]);
            expect(CLIENT_DENIED_ACTIONS.has(a), a).toBe(true);
        }
    });
});

describe('Help: filing needs no permission', () => {
    it('support: is protected, both filing actions are any session, and neither is refused to a Client', () => {
        expect(PROTECTED_PREFIXES).toContain('support:');
        expect(fullPermissionMap['support:file_report']).toBe('user:manage:self');
        expect(fullPermissionMap['support:file_ask']).toBe('user:manage:self');
        for (const a of ['support:file_report', 'support:file_ask']) {
            expect(actions).toHaveProperty([a]);
            expect(CLIENT_DENIED_ACTIONS.has(a)).toBe(false);
            expect(CLIENT_DENIED_NAMESPACES.some((p) => a.startsWith(p))).toBe(false);
        }
    });
});
