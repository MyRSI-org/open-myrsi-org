// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    signalOperatorRemovedStep, SIGNAL_OPERATOR_TITLE, SIGNAL_OPERATOR_BODY, SIGNAL_OPERATOR_NOTICE_KEY,
} from '../lib/db/uplift/steps/eamNotes';
import { COMMS_AUDIENCE, COMMS_LINK, COMMS_MODULE } from '../lib/db/uplift/steps/comms';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { itemForView, labelForView } from '../lib/navManifest';
import { permissionSatisfied } from '../lib/permissionImplications';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';

// =============================================================================
// The one first-run notice the emergency message brings: Signal Operator was removed
// (lib/db/uplift/steps/eamNotes.ts).
//   - one FYI notice for every org, to the people who could use it (radio:manage), on the `comms`
//     tag, with the words and the link to the Comms console — and nothing read, nothing owed;
//   - the PLACE it names is real: the link is the view the console lives at, and that view is
//     gated on the notice's own audience permission (a holder can open it; the frozen row never
//     points at nothing);
//   - registered for release 16.0, after the nets census; the runner writes it, frozen, once.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000f1';
const org: UpliftOrg = { id: ORG, slug: 'sig-org', name: 'Signal Org', suspended: false };

describe('comms.signal_operator_removed', () => {
    it('plans one FYI notice to radio:manage, in its words, reading nothing', async () => {
        const store = makeRowStore({});
        const out = await signalOperatorRemovedStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        expect(out).toEqual({
            notices: [{
                module: 'comms', key: SIGNAL_OPERATOR_NOTICE_KEY, priority: 45, audiencePermission: 'radio:manage',
                title: 'Signal Operator was removed', body: 'To reach someone, call them on their net.',
                link: 'radio-control', linkLabel: 'Have a look →',
            }],
            carried: 0, defaulted: [], unmatched: { count: 0, ids: [] },
        });
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(SIGNAL_OPERATOR_TITLE).toBe(out.notices[0].title);
        expect(SIGNAL_OPERATOR_BODY).toBe(out.notices[0].body);
    });

    it('owes nothing, belongs to 16.0, rides the comms tag, and runs after the nets census', () => {
        expect(signalOperatorRemovedStep).toMatchObject({ id: 'comms.signal_operator_removed', release: '16.0', module: COMMS_MODULE, rule: 'D-380' });
        expect(signalOperatorRemovedStep.owedSources).toEqual([]);
        expect(signalOperatorRemovedStep.apply).toBeUndefined();
        expect(releaseNoticeTagReach('comms')).toEqual({ kind: 'always' });
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids).toContain('comms.signal_operator_removed');
        expect(ids.indexOf('comms.signal_operator_removed')).toBeGreaterThan(ids.indexOf('comms.nets'));
    });

    it('the place is real: its link is OPERATE › Comms, which the notice\'s own audience opens (comms:manage, radio:manage its alias)', () => {
        expect(COMMS_LINK).toBe('radio-control');
        expect(labelForView(COMMS_LINK)).toBe('Comms');
        const item = itemForView(COMMS_LINK);
        expect(item).not.toBeNull();
        // The session's hasPermission reads the ladder (contexts/SessionContext.tsx).
        const ctx = (perms: string[]) => ({ hasPermission: (p: string) => permissionSatisfied(perms, p), isClient: false, features: {}, governmentsEnabled: false });
        expect(item?.gate(ctx([COMMS_AUDIENCE]))).toBe(true);
        expect(item?.gate(ctx(['user:receive:eam']))).toBe(false);
    });

    it('the runner writes it once, frozen, for the org', async () => {
        const store = makeRowStore({ organizations: [orgRow(ORG, 'sig-org')], release_notices: [], notifications: [] });
        const notify = vi.fn();
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [signalOperatorRemovedStep] });
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [signalOperatorRemovedStep] });
        const rows = store.tables.release_notices.filter((r) => r.key === SIGNAL_OPERATOR_NOTICE_KEY);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ organization_id: ORG, module: 'comms', audience_permission: 'radio:manage', title: 'Signal Operator was removed' });
        expect(notify).not.toHaveBeenCalled();
    });
});
