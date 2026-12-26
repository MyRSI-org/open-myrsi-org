// hr:set_pipeline is hr_set_pipeline's one caller.
//   - locks: the first stage (REVIEW) and the last (DECISION) keep their places and may be renamed, never removed or
//     replaced; a preset keeps them too, renamed to the preset's words;
//   - CAS: a moved base is refused in words (STALE_PIPELINE), nothing written;
//   - in use: a stage with open applications on it cannot be removed (STAGE_IN_USE), nothing written;
//   - shape refusals are said before the database is asked (the rpc never runs); the act is hr:admin's.
// The function is modelled here by its three rules (version, in use, write), so a test reads the outcome off the rows.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, STAGE, resetRecruitment, application } = await import('./fixtures/recruitmentWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { setPipeline, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');
const { fullPermissionMap } = await import('../api/services');

const admin = { userId: U.owner, permissions: ['hr:admin'] };
let rpcCalls = 0;

type Item = { id: string | null; name: string; stage_type: string; due_days: number | null };
beforeEach(() => {
    resetRecruitment();
    W.db.tables.hr_settings[0].pipeline_version = 3;
    rpcCalls = 0;
    let next = 900;
    W.db.rpc = async (fn: string, args: Record<string, unknown>) => {
        if (fn !== 'hr_set_pipeline') return { data: null, error: { code: '42883', message: 'no such function' } };
        rpcCalls++;
        const settings = W.db.tables.hr_settings[0];
        if (settings.pipeline_version !== args.p_base_version) return { data: null, error: { code: 'P0001', message: 'stale_list' } };
        const items = args.p_stages as Item[];
        const kept = new Set(items.map((i) => i.id).filter(Boolean));
        const removed = W.db.tables.hr_pipeline_stages.filter((s) => !kept.has(s.id as string)).map((s) => s.id);
        const inUse = W.db.tables.hr_applications.some((a) => removed.includes(a.stage_id) && (a.outcome === null || a.outcome === 'on_hold'));
        if (inUse) return { data: null, error: { code: 'P0001', message: 'stage_in_use' } };
        W.db.tables.hr_pipeline_stages = items.map((i, n) => ({
            id: i.id ?? `00000000-0000-4000-8000-000000000${next++}`, organization_id: ORG, name: i.name, stage_type: i.stage_type, position: n + 1, due_days: i.due_days,
        }));
        settings.pipeline_version = (settings.pipeline_version as number) + 1;
        return { data: W.db.tables.hr_pipeline_stages.map(({ id, name, stage_type, position, due_days }) => ({ id, name, stage_type, position, due_days })), error: null };
    };
});

const names = () => W.db.tables.hr_pipeline_stages.map((s) => s.name);
const ids = () => W.db.tables.hr_pipeline_stages.map((s) => s.id);

describe('hr:set_pipeline', () => {
    it('is hr:admin at the map and in the writer', async () => {
        expect(fullPermissionMap['hr:set_pipeline']).toBe('hr:admin');
        const r = await refusal(setPipeline(ORG, { userId: U.owner, permissions: ['hr:manager'] }, { preset: 'minimal', baseVersion: 3 }));
        expect(r).toMatchObject({ httpStatus: 403 });
        expect(rpcCalls).toBe(0);
    });

    it('renames, reorders and adds between the locked ends; the version moves on', async () => {
        const r = await setPipeline(ORG, admin, {
            baseVersion: 3,
            stages: [
                { id: STAGE.applied, name: 'Received', stageType: 'review' },
                { id: STAGE.chat, name: 'Chat', stageType: 'conversation' },
                { id: STAGE.read, name: 'Read', stageType: 'screening' },
                { name: 'Trial flight', stageType: 'trial', dueDays: 7 },
                { id: STAGE.decided, name: 'Decided', stageType: 'decision' },
            ],
        });
        expect(r.version).toBe(4);
        expect(names()).toEqual(['Received', 'Chat', 'Read', 'Trial flight', 'Decided']);
        expect(ids()[0]).toBe(STAGE.applied);
        expect(ids()[4]).toBe(STAGE.decided);
        expect(W.broadcasts).toContainEqual(expect.objectContaining({ event: 'hr_update', payload: { kind: 'pipeline' } }));
        // One audit record, as the settings and the checklist write; no stage names in it.
        expect(W.audits).toEqual([{ event: 'hr.pipeline.updated', outcome: 'allowed', organizationId: ORG, actorUserId: U.owner, stages: 5, preset: null, version: 4 }]);
    });

    it('locks: the first and last stages cannot be removed or replaced, even by a fresh stage of the right type', async () => {
        const before = JSON.stringify(W.db.tables.hr_pipeline_stages);
        const fresh = await refusal(setPipeline(ORG, admin, {
            baseVersion: 3,
            stages: [{ name: 'New review', stageType: 'review' }, { id: STAGE.decided, name: 'Decided', stageType: 'decision' }],
        }));
        expect(fresh).toMatchObject({ httpStatus: 400, clientCode: 'PIPELINE_LOCKED', message: RECRUITMENT_WORDS.pipelineLocks });
        const moved = await refusal(setPipeline(ORG, admin, {
            baseVersion: 3,
            stages: [{ id: STAGE.applied, name: 'Applied', stageType: 'review' }, { id: STAGE.read, name: 'Decided', stageType: 'decision' }],
        }));
        expect(moved).toMatchObject({ clientCode: 'PIPELINE_LOCKED' });
        expect(rpcCalls).toBe(0);
        expect(JSON.stringify(W.db.tables.hr_pipeline_stages)).toBe(before);
    });

    it('a preset keeps the locked ends, renamed to its words', async () => {
        await setPipeline(ORG, admin, { preset: 'minimal', baseVersion: 3 });
        expect(W.db.tables.hr_pipeline_stages.map((s) => [s.id, s.name])).toEqual([[STAGE.applied, 'Applied'], [STAGE.decided, 'Decided']]);
    });

    it('CAS: a moved base is refused in words, nothing written', async () => {
        const before = JSON.stringify(W.db.tables.hr_pipeline_stages);
        const r = await refusal(setPipeline(ORG, admin, { preset: 'minimal', baseVersion: 2 }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'STALE_PIPELINE', message: RECRUITMENT_WORDS.pipelineStale });
        expect(JSON.stringify(W.db.tables.hr_pipeline_stages)).toBe(before);
    });

    it('in use: a stage with an open application (or one on hold) cannot go; a decided one does not hold it', async () => {
        application('00000000-0000-4000-8000-000000000801', 50, { stage_id: STAGE.chat, outcome: 'on_hold' });
        const before = JSON.stringify(W.db.tables.hr_pipeline_stages);
        const r = await refusal(setPipeline(ORG, admin, { preset: 'minimal', baseVersion: 3 }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'STAGE_IN_USE', message: RECRUITMENT_WORDS.stageInUse });
        expect(JSON.stringify(W.db.tables.hr_pipeline_stages)).toBe(before);
        W.db.tables.hr_applications.at(-1)!.outcome = 'declined';
        await setPipeline(ORG, admin, { preset: 'minimal', baseVersion: 3 });
        expect(names()).toEqual(['Applied', 'Decided']);
    });

    it('a shape the function would refuse is said first, and the database is not asked', async () => {
        const one = await refusal(setPipeline(ORG, admin, { baseVersion: 3, stages: [{ id: STAGE.applied, name: 'Applied', stageType: 'review' }] }));
        expect(one).toMatchObject({ httpStatus: 400, message: RECRUITMENT_WORDS.pipelineLocks });
        const twin = await refusal(setPipeline(ORG, admin, {
            baseVersion: 3,
            stages: [{ id: STAGE.applied, name: 'Applied', stageType: 'review' }, { name: 'decided', stageType: 'trial' }, { id: STAGE.decided, name: 'Decided', stageType: 'decision' }],
        }));
        expect(twin).toMatchObject({ httpStatus: 400, message: RECRUITMENT_WORDS.pipeline.name_taken });
        const noBase = await refusal(setPipeline(ORG, admin, { preset: 'minimal' }));
        expect(noBase).toMatchObject({ httpStatus: 400 });
        expect(rpcCalls).toBe(0);
    });
});
