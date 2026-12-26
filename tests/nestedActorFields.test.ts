// Who acts is the session, whatever the payload's shape. The dispatcher forces ACTOR_ID_FIELDS at the TOP of the payload; an object
// inside it keeps what was sent, so a handler must never read who is acting from one.
//
// The walk below is the whole answer, taken from the compiler over the real registry:
//  - every registered action's declared payload, every object and list inside it: an actor-identity name there is listed with
//    the reason nobody reads it as the actor. A new one is red until it is judged here;
//  - every place in api/ and lib/ that reads such a name off a value with no declared shape (an index signature, any, unknown,
//    an inline cast), where the first walk sees nothing. Each is a row, an answer or the top of a payload.
// Then the handlers that spread a client object beside the caller's id are driven: the caller's id is the one that lands.
//
// Mutation-proved: an actor field added inside a payload type; a read of `updates.userId` off a Record; a spread after the
// caller's id in each gov handler (`{ userId, ...electionData }`); createServiceRequest handed newRequest.clientId.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

const h = vi.hoisted(() => ({ got: [] as Array<[string, unknown]> }));
vi.mock('../lib/db', async (importOriginal) => {
    const first = (name: string) => async (data: { userId?: unknown }) => { h.got.push([name, data.userId]); return null; };
    const second = (name: string) => async (_data: unknown, userId: unknown) => { h.got.push([name, userId]); return { id: 'SR-1', serviceType: 'Medical', urgency: 'Low' }; };
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        createElection: first('createElection'),
        callByElection: first('callByElection'),
        createLegislation: first('createLegislation'),
        createMotion: first('createMotion'),
        updateLegislation: async (_id: unknown, _updates: unknown, _org: unknown, userId: unknown) => { h.got.push(['updateLegislation', userId]); return null; },
        isClientCaller: async () => true,
        createServiceRequest: second('createServiceRequest'),
        createAdHocServiceRequest: second('createAdHocServiceRequest'),
    };
});

const { ACTOR_ID_FIELDS, actions } = await import('../api/services');

const ORG = '11111111-1111-4111-8111-111111111111';
const ME = 5;
const OTHER = 99;

beforeEach(() => { h.got = []; });

/** [action, where, why nobody reads it as the actor]. A hydrated entity handed back whole is not read past the handler's own allowlist. */
const JUDGED: ReadonlyArray<readonly [string, string, string]> = [
    ['operation:set_payout_splits', 'splits.[].userId', 'who is paid: checked against the roster'],
    ['request:create', 'newRequest.responderElements.[].userId', 'never read'],
    ['request:create_adhoc', 'newRequest.responderElements.[].userId', 'never read'],
    ['gov:create_branch', 'branchData.positions.[].currentHolders.[].userId', 'never read'],
    ['gov:create_branch', 'branchData.positions.[].currentHolders.[].appointedById', 'never read'],
    ['gov:update_branch', 'updates.positions.[].currentHolders.[].userId', 'never read'],
    ['gov:update_branch', 'updates.positions.[].currentHolders.[].appointedById', 'never read'],
    ['gov:create_position', 'positionData.currentHolders.[].userId', 'never read'],
    ['gov:create_position', 'positionData.currentHolders.[].appointedById', 'never read'],
    ['gov:update_position', 'updates.currentHolders.[].userId', 'never read'],
    ['gov:update_position', 'updates.currentHolders.[].appointedById', 'never read'],
    ['gov:update_election', 'updates.position.currentHolders.[].userId', 'never read'],
    ['gov:update_election', 'updates.position.currentHolders.[].appointedById', 'never read'],
    ['gov:update_election', 'updates.createdById', 'never read'],
    ['gov:update_election', 'updates.candidates.[].userId', 'never read'],
    ['gov:create_legislation', 'legislationData.authorId', 'never read: the author is the caller, below'],
    ['gov:create_legislation', 'legislationData.sponsorPosition.currentHolders.[].userId', 'never read'],
    ['gov:create_legislation', 'legislationData.sponsorPosition.currentHolders.[].appointedById', 'never read'],
    ['gov:create_legislation', 'legislationData.comments.[].userId', 'never read'],
    ['gov:create_legislation', 'legislationData.votes.[].userId', 'never read'],
    ['gov:update_legislation', 'updates.authorId', 'never read: the author is the row\'s'],
    ['gov:update_legislation', 'updates.sponsorPosition.currentHolders.[].userId', 'never read'],
    ['gov:update_legislation', 'updates.sponsorPosition.currentHolders.[].appointedById', 'never read'],
    ['gov:update_legislation', 'updates.comments.[].userId', 'never read'],
    ['gov:update_legislation', 'updates.votes.[].userId', 'never read'],
];

/** [file, what is read, how many reads, what it is]. */
const LOOSE: ReadonlyArray<readonly [string, string, number, string]> = [
    ['api/actions/blueprints.ts', '{ userId }', 1, 'the top of the payload, forced'],
    ['api/actions/blueprints.ts', '{ adminId }', 1, 'the top of the payload, dropped'],
    ['api/actions/operations.ts', 'opData.userId', 2, 'operation:create\'s payload, its top, forced'],
    ['api/services.ts', 'payload.userId', 2, 'the forcing itself'],
    ['lib/auth.ts', 'payload.userId', 3, 'a signed token (verifyToken; the third: a v15-shaped token bound by its issue time)'],
    ['lib/db/commsLog.ts', 'first.actorId', 1, 'a built line'],
    ['lib/db/intel.ts', '(r as { createdById?: number }).createdById', 1, 'a row read back'],
    ['lib/db/opGuests.ts', 's.userId', 1, 'stored splits, projected for a guest'],
    ['lib/db/ops.ts', 'opData.userId', 1, 'operation:create\'s payload, its top, forced'],
    ['lib/occupancy.ts', 'v.userId', 3, 'a presence row'],
    ['lib/operations/guestProjection.ts', '(l as { authorId?: unknown }).authorId', 1, 'a log line, projected'],
    ['lib/starcomms.ts', 'asRecord(o).userId', 1, 'the shard\'s answer'],
    ['lib/starcomms.ts', 'o.userId', 1, 'the shard\'s answer'],
    ['lib/support/triageLanes.ts', 'v.reporterId', 4, 'a report row'],
];

/** The two supply stores' acts (lib/db/logisticsSupply.ts supplyActions), named by a template. */
const SUPPLY = ['qm', 'warehouse'].flatMap((ns) => ['ask_supply', 'close_supply', 'receive_supply', 'decline_supply_offer', 'offer_supply', 'withdraw_supply_offer'].map((a) => `${ns}:${a}`));

describe('no handler reads who is acting from inside the payload', () => {
    it('every nested actor-identity name in every registered payload, and every read of one off a shapeless value, is judged', { timeout: timeBudget(180_000) }, () => {
        const names = new Set(ACTOR_ID_FIELDS);
        const cfg = ts.getParsedCommandLineOfConfigFile('tsconfig.server.json', {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); } });
        const program = ts.createProgram(['api/services.ts'], cfg!.options);
        const checker = program.getTypeChecker();
        const root = process.cwd().replace(/\\/g, '/') + '/';
        const fileOf = (sf: ts.SourceFile) => sf.fileName.replace(/\\/g, '/').replace(root, '');
        const bare = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? bare(e.expression) : e);
        const parts = (t: ts.Type): readonly ts.Type[] => (t.isUnionOrIntersection() ? t.types.flatMap(parts) : [t]);

        // 1. The declared payloads, from the registry's own maps.
        const services = program.getSourceFiles().find((sf) => fileOf(sf) === 'api/services.ts')!;
        let registry: ts.ObjectLiteralExpression | undefined;
        services.forEachChild((n) => {
            if (!ts.isVariableStatement(n)) return;
            for (const d of n.declarationList.declarations) if (d.name.getText(services) === 'actions' && d.initializer && ts.isObjectLiteralExpression(d.initializer)) registry = d.initializer;
        });
        // The acts a factory builds have names the compiler cannot say: its payloads are walked under them.
        const supplyFile = program.getSourceFiles().find((sf) => fileOf(sf) === 'lib/db/logisticsSupply.ts')!;
        const supplyActs: Array<{ name: string; type: ts.Type }> = [];
        supplyFile.forEachChild((n) => {
            if (!ts.isFunctionDeclaration(n) || n.name?.text !== 'supplyActions') return;
            const made = checker.getIndexTypeOfType(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(n)!), ts.IndexKind.String);
            for (const t of made ? parts(made) : []) for (const name of SUPPLY) supplyActs.push({ name, type: t });
        });
        const nested = new Set<string>();
        const walked = new Set<string>();
        for (const map of registry!.properties.filter(ts.isSpreadAssignment).map((p) => p.expression)) {
            const acts: Array<{ name: string; type: ts.Type }> = checker.getTypeAtLocation(map).getProperties().map((a) => ({ name: a.name, type: checker.getTypeOfSymbolAtLocation(a, map) }));
            for (const action of [...acts, ...supplyActs.splice(0)]) {
                walked.add(action.name);
                const param = action.type.getCallSignatures()[0]?.parameters[0];
                if (!param) continue;
                const seen = new Set<string>();
                const walk = (type: ts.Type, path: string[]): void => {
                    if (path.length > 5) return;
                    for (const t of parts(type)) {
                        if (!(t.flags & ts.TypeFlags.Object)) continue;
                        if (checker.isArrayType(t) || checker.isTupleType(t)) { for (const x of checker.getTypeArguments(t as ts.TypeReference)) walk(x, [...path, '[]']); continue; }
                        const key = `${(t as unknown as { id: number }).id}@${path.join('.')}`;
                        if (seen.has(key) || t.getCallSignatures().length) continue;
                        seen.add(key);
                        for (const p of t.getProperties()) {
                            if (path.length === 0 && p.name === 'user') continue; // the dispatcher's resolved member
                            if (path.length > 0 && names.has(p.name)) nested.add(`${action.name} ${[...path, p.name].join('.')}`);
                            walk(checker.getTypeOfSymbolAtLocation(p, map), [...path, p.name]);
                        }
                    }
                };
                walk(checker.getTypeOfSymbolAtLocation(param, map), []);
            }
        }
        // Every registered action was walked.
        expect(Object.keys(actions).filter((a) => !walked.has(a))).toEqual([]);
        expect([...nested].sort()).toEqual(JUDGED.map(([a, p]) => `${a} ${p}`).sort());

        // 2. The reads off a value with no declared shape.
        const shapeless = (t: ts.Type): boolean => parts(t).some((x) => !!(x.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) || !!checker.getIndexTypeOfType(x, ts.IndexKind.String));
        const loose = new Map<string, number>();
        for (const sf of program.getSourceFiles()) {
            const file = fileOf(sf);
            if (!/^(api|lib)\//.test(file) || sf.isDeclarationFile) continue;
            const note = (what: string) => loose.set(`${file} ${what}`, (loose.get(`${file} ${what}`) ?? 0) + 1);
            const visit = (n: ts.Node): void => {
                if (ts.isObjectBindingPattern(n)) {
                    for (const el of n.elements) {
                        const name = (el.propertyName ?? el.name).getText(sf);
                        if (names.has(name) && !el.dotDotDotToken && shapeless(checker.getTypeAtLocation(n))) note(`{ ${name} }`);
                    }
                }
                const read = ts.isPropertyAccessExpression(n) ? n.name.text
                    : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ? n.argumentExpression.text : null;
                if (read !== null && names.has(read)) {
                    const base = (n as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression;
                    if (ts.isAsExpression(bare(base)) || shapeless(checker.getTypeAtLocation(base))) note(n.getText(sf).replace('?.', '.'));
                }
                ts.forEachChild(n, visit);
            };
            visit(sf);
        }
        expect([...loose].map(([k, n]) => `${k} x${n}`).sort()).toEqual(LOOSE.map(([f, w, n]) => `${f} ${w} x${n}`).sort());
    });

    const forged = Object.fromEntries(ACTOR_ID_FIELDS.map((f) => [f, OTHER]));
    const blob = { ...forged, clientId: OTHER, ownerId: OTHER, title: 'T', positionId: 1, serviceType: 'Medical', location: 'Lorville', description: 'd', urgency: 'Low' };
    const user = { id: ME, organizationId: ORG, roleId: 1, permissions: [] };
    it.each([
        ['gov:create_election', { electionData: blob }, 'createElection'],
        ['gov:call_by_election', { electionData: blob }, 'callByElection'],
        ['gov:create_legislation', { legislationData: blob }, 'createLegislation'],
        ['gov:update_legislation', { legislationId: 1, updates: blob }, 'updateLegislation'],
        ['gov:create_motion', { motionData: blob }, 'createMotion'],
        ['request:create', { newRequest: blob }, 'createServiceRequest'],
        ['request:create_adhoc', { newRequest: blob }, 'createAdHocServiceRequest'],
    ])('%s: the caller acts, whatever ids the object carries', async (action, payload, landed) => {
        await actions[action]({ ...payload, userId: ME, organizationId: ORG, user });
        expect(h.got).toEqual([[landed, ME]]);
    });
});
