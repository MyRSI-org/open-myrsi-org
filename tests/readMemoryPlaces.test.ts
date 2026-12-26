import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { RULED_IN, isRuledIn } from '../lib/readMemory';

// Going back to a page: every read a page makes is placed, in or out, by name. A new call of one of the five read hooks, or a new hook
// that reads for itself, fails here until it is placed; in means lib/readMemory.ts rules its query in, with a line of evidence from its
// reader. Never Intelligence, personnel files, the court, money or reports.

/** Why a read is out. Every excluded family, by name. */
const FAMILIES = {
    intel: 'Intelligence (intel_*)',
    personnel: 'personnel records, a member\'s own detail (user_detail), training records',
    hr: 'HR and casework: recruitment, interviews, onboarding, bans, appeals',
    court: 'the court, cases and judgments',
    money: 'finances and any money figure: the treasury, prices, contracts, a repair\'s charge, an offered price',
    kit: 'a member\'s own kit: issuances, asks, overdue, the Q-Record, movements naming who it went to',
    support: 'support, reports and access asks',
    operation: 'a sealed or PIN operation\'s read, or one that names operations as the viewer may see them',
    clearance: 'the reader drops or hides by clearance, caveats or the D-774 partner rule (the Wiki, every Alliances read, events\' allies, structure\'s levels)',
    reason: 'a reason or a decline somebody wrote is on the row, or how a vote stands',
    console: 'the admin console: figures over every family, and forms seeded from the read',
    form: 'a form, a dialog or a picker is seeded from it: the fresh answer only',
    unruled: 'nothing excludes it; nobody has ruled it in',
    outside: 'no member is signed in (the public pages, the portal, a kit preview)',
} as const;
type Family = keyof typeof FAMILIES;

interface Place {
    calls: number;
    /** The queries of its calls that are ruled in and marked on screen. */
    in?: readonly string[];
    /** What its other calls are. */
    out?: Family;
}

const PLACES: Record<string, Place> = {
    'components/shared/ui/surface/FilterKitPreview.tsx#useCursorPages': { calls: 1, out: 'outside' },
    'components/views/academy/courses/CoursesPage.tsx#useCursorPages': { calls: 1, in: ['academy_courses'] },
    'components/views/academy/learning/CataloguePage.tsx#useCursorPages': { calls: 1, out: 'personnel' },
    'components/views/academy/records/RecordsPage.tsx#useCursorPages': { calls: 3, out: 'personnel' },
    'components/views/academy/runs/RunsPage.tsx#useCursorPages': { calls: 1, in: ['academy_runs'] },
    'components/views/academy/workspace/ReviewHistory.tsx#useCursorPages': { calls: 1, out: 'reason' },
    'components/views/account/MyReports.tsx#useCursorPages': { calls: 1, out: 'support' },
    'components/views/admin/console/analytics/AnalyticsPage.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/connections/BotSection.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/modules/JusticeModeSetting.tsx#useConsoleRead': { calls: 1, out: 'court' },
    'components/views/admin/console/modules/ModulesPage.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/people/AccessAsksPage.tsx#useCursorPages': { calls: 1, out: 'support' },
    'components/views/admin/console/people/AppealCaseRecord.tsx#useConsoleRead': { calls: 1, out: 'hr' },
    'components/views/admin/console/people/BansPage.tsx#useConsoleRead': { calls: 2, out: 'hr' },
    'components/views/admin/console/people/setup/setupHooks.ts#useConsoleRead': { calls: 1, out: 'hr' },
    'components/views/admin/console/platform/AuditLogPage.tsx#useCursorPages': { calls: 1, out: 'console' },
    'components/views/admin/console/platform/DataPage.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/publicFace/useBrandingFace.ts#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/shell/ConsoleHomeContext.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/structure/StructureIndexPage.tsx#useConsoleRead': { calls: 2, out: 'clearance' },
    'components/views/admin/console/structure/officeGrants/PolicyBlock.tsx#useConsoleRead': { calls: 1, out: 'console' },
    'components/views/admin/console/support/MemberReportsPage.tsx#useConsoleRead': { calls: 1, out: 'support' },
    'components/views/blueprints/BlueprintsView.tsx#useRead': { calls: 1, out: 'money' },
    'components/views/alliances/shared/useLinkRead.ts#useAllianceRead': { calls: 1, out: 'clearance' },
    'components/views/blueprints/CraftablePage.tsx#useRead': { calls: 1, in: ['blueprint_craftable'] },
    'components/views/blueprints/RegistryPage.tsx#useRead': { calls: 1, out: 'form' },
    'components/views/broadcasts/BroadcastsView.tsx#useCursorPages': { calls: 1, in: ['eam_log'] },
    // The org's face on the client's pages (org_face): org-public, read as each page opens; nobody has ruled it in.
    'components/views/client/orgFaceModel.ts#useRead': { calls: 1, out: 'unruled' },
    'components/views/events/PatchDayCard.tsx#useRead': { calls: 2, out: 'form' },
    'components/views/finances/ledger/LedgerPage.tsx#useCursorPages': { calls: 1, out: 'money' },
    'components/views/finances/money/MoneySection.tsx#useCursorPages': { calls: 1, out: 'money' },
    'components/views/fleet/bookings/BookingsPage.tsx#useFleetRead': { calls: 3, out: 'operation' },
    'components/views/fleet/diagrams/DiagramCanvas.tsx#useFleetRead': { calls: 2, out: 'form' },
    'components/views/fleet/diagrams/DiagramRecordPage.tsx#useFleetRead': { calls: 2, out: 'operation' },
    'components/views/fleet/diagrams/DiagramsPage.tsx#useCursorPages': { calls: 1, out: 'operation' },
    'components/views/fleet/diagrams/LiveDiagramPages.tsx#useFleetRead': { calls: 2, out: 'unruled' },
    'components/views/fleet/fleetReads.ts#useFleetRead': { calls: 2, out: 'operation' },
    'components/views/fleet/groups/GroupsReading.tsx#useFleetRead': { calls: 1, out: 'form' },
    'components/views/fleet/hangar/HangarPage.tsx#useFleetRead': { calls: 2, out: 'operation' },
    'components/views/fleet/hull/HullDialogs.tsx#useFleetRead': { calls: 1, out: 'form' },
    'components/views/fleet/hull/HullRecordPage.tsx#useFleetRead': { calls: 2, out: 'form' },
    'components/views/fleet/hulls/HullsPage.tsx#useFleetRead': { calls: 7, in: ['fleet_berths', 'fleet_groups', 'fleet_register'], out: 'operation' },
    'components/views/fleet/loans/LoanDialogs.tsx#useFleetRead': { calls: 1, out: 'form' },
    'components/views/fleet/maintenance/CoverTab.tsx#useFleetRead': { calls: 1, out: 'unruled' },
    'components/views/fleet/maintenance/LoansTab.tsx#useFleetRead': { calls: 1, out: 'clearance' },
    'components/views/fleet/maintenance/RepairDialogs.tsx#useFleetRead': { calls: 1, out: 'form' },
    'components/views/fleet/maintenance/RepairsTab.tsx#useFleetRead': { calls: 2, out: 'money' },
    'components/views/fleet/overview/OverviewPage.tsx#useFleetRead': { calls: 3, out: 'operation' },
    'components/views/fleet/register/RegisterPage.tsx#useFleetRead': { calls: 2, out: 'form' },
    'components/views/fleet/setup/SetupPage.tsx#useFleetRead': { calls: 3, out: 'form' },
    'components/views/government/ElectionsTab.tsx#useCursorPages': { calls: 1, out: 'reason' },
    'components/views/government/LegislationTab.tsx#useCursorPages': { calls: 1, out: 'reason' },
    'components/views/government/MotionsTab.tsx#useCursorPages': { calls: 1, out: 'reason' },
    'components/views/government/OrdersTab.tsx#useCursorPages': { calls: 1, out: 'reason' },
    'components/views/government/justice/CasesPage.tsx#useCursorPages': { calls: 1, out: 'court' },
    'components/views/government/justice/JusticeLists.tsx#useCursorPages': { calls: 1, out: 'court' },
    // The org's Terms of Service: read as Help's page, the send form's "Read them" and Branding › Clients open; Clients seeds
    // its editor from it, so the fresh answer only.
    'components/views/help/termsModel.ts#useRead': { calls: 1, out: 'form' },
    'components/views/intel/FilerReports.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/IntelIndex.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/SubjectFile.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/SubjectAssociates.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/advisories/AdvisoriesPage.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/bulletins/BulletinsPage.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/intel/collection/CollectionPage.tsx#useCursorPages': { calls: 2, out: 'intel' },
    'components/views/intel/WatchList.tsx#useCursorPages': { calls: 1, out: 'intel' },
    'components/views/logistics/era/EraPage.tsx#useRead': { calls: 1, out: 'form' },
    'components/views/logistics/hub/hubReads.ts#useRead': { calls: 13, in: ['logistics_short', 'logistics_short'], out: 'kit' },
    'components/views/logistics/ledger/LedgerPage.tsx#useCursorPages': { calls: 1, out: 'kit' },
    'components/views/logistics/ledger/LedgerPage.tsx#useRead': { calls: 1, out: 'kit' },
    'components/views/logistics/short/ShortListPage.tsx#useRead': { calls: 4, out: 'reason' },
    'components/views/marketplace/contracts/ContractsPage.tsx#useCursorPages': { calls: 1, out: 'money' },
    'components/views/marketplace/desk/ReportDeskPage.tsx#useCursorPages': { calls: 1, out: 'support' },
    'components/views/marketplace/listings/ListingsPage.tsx#useCursorPages': { calls: 1, out: 'money' },
    'components/views/marketplace/listings/OrgListingFields.tsx#useRead': { calls: 3, out: 'form' },
    'components/views/marketplace/org/OrgTradesPage.tsx#useCursorPages': { calls: 3, out: 'money' },
    'components/views/operations/dispatch/CommsLogPage.tsx#useCursorPages': { calls: 1, out: 'operation' },
    'components/views/operations/plan/OrbatCard.tsx#useFleetRead': { calls: 1, out: 'operation' },
    'components/views/operations/plan/StoresCard.tsx#useRead': { calls: 3, out: 'operation' },
    'components/views/peopleOps/casework/CaseworkRegister.tsx#useCursorPages': { calls: 1, out: 'hr' },
    'components/views/peopleOps/interviews/InterviewsPage.tsx#useCursorPages': { calls: 1, out: 'hr' },
    'components/views/peopleOps/onboarding/OnboardingPage.tsx#useCursorPages': { calls: 1, out: 'hr' },
    'components/views/peopleOps/recruitment/RecruitmentPage.tsx#useCursorPages': { calls: 1, out: 'hr' },
    'components/views/personnel/record/HistoryStream.tsx#useCursorPages': { calls: 1, out: 'personnel' },
    'components/views/personnel/record/PeopleOpsManage.tsx#useCursorPages': { calls: 1, out: 'hr' },
    'components/views/personnel/record/YourCasesSection.tsx#useCursorPages': { calls: 1, out: 'court' },
    'components/views/places/HullPicker.tsx#useFleetRead': { calls: 1, out: 'form' },
    'components/views/quartermaster/IssueKitModal.tsx#useRead': { calls: 2, out: 'form' },
    'components/views/quartermaster/QuartermasterView.tsx#useRead': { calls: 2, out: 'kit' },
    'components/views/quartermaster/armoury/ArmouryPage.tsx#useRead': { calls: 3, in: ['qm_inventory'], out: 'form' },
    'components/views/quartermaster/dialogs/AskKitDialog.tsx#useRead': { calls: 1, out: 'form' },
    'components/views/quartermaster/record/QRecordPage.tsx#useRead': { calls: 1, out: 'kit' },
    'components/views/quartermaster/record/useQRecord.ts#useRead': { calls: 1, out: 'kit' },
    'components/views/quartermaster/requests/RequestsPage.tsx#useCursorPages': { calls: 1, out: 'kit' },
    'components/views/quartermaster/requests/RequestsPage.tsx#useRead': { calls: 5, out: 'kit' },
    'components/views/warehouse/stock/StockPage.tsx#useRead': { calls: 1, out: 'kit' },
    'components/views/warehouse/withdrawals/WithdrawalsPage.tsx#useCursorPages': { calls: 1, out: 'kit' },
    'components/views/warehouse/withdrawals/WithdrawalsPage.tsx#useRead': { calls: 1, out: 'kit' },
    'components/views/wiki/WikiWanted.tsx#useCursorPages': { calls: 1, out: 'clearance' },
    'components/views/wiki/reader/WikiFoot.tsx#useCursorPages': { calls: 1, out: 'clearance' },
    'hooks/useConsolePageMeta.ts#useConsoleRead': { calls: 1, out: 'console' },
    'hooks/useEvents.ts#useCursorPages': { calls: 1, out: 'clearance' },
    'hooks/useStructure.ts#useConsoleRead': { calls: 2, out: 'clearance' },
};

/** Every other hook that reads a subset for itself. Each is out: it holds no place in the memory. */
const OTHER_HOOKS: Record<string, Family> = {
    'components/shared/duty/crewShips.ts#useCrewShips': 'form',
    'components/views/academy/record/useAcademyRecord.ts#useAcademyRecord': 'personnel',
    'components/views/academy/shell/AcademyView.tsx#useInReviewCount': 'unruled',
    'components/views/admin/console/people/clientWords.ts#useClientWords': 'console',
    'components/views/finances/money/useMoneyRead.ts#useMoneyRead': 'money',
    'components/views/finances/useFinanceRead.ts#useFinanceRead': 'money',
    'components/views/fleet/useHangarHulls.ts#useHangarHulls': 'form',
    'components/views/government/legislation/useActsInForce.ts#useActsInForce': 'form',
    'components/views/government/shell/useGovRecord.ts#useGovRecord': 'court',
    'components/views/help/ChangeLogView.tsx#useCredits': 'unruled',
    'components/views/intel/bulletins/RaiseBulletinModal.tsx#useBulletinPartners': 'intel',
    'components/views/intel/useIntelRead.ts#useIntelRead': 'intel',
    'components/views/operations/centre/AwardsPendingCard.tsx#useAwardsPending': 'operation',
    'components/views/operations/centre/useMyCommends.ts#useMyCommends': 'personnel',
    // The centre's Past: read only when Older is pressed, names operations as the viewer may see them.
    'components/views/operations/centre/usePastOperations.ts#usePastOperations': 'operation',
    'components/views/operations/requests/RiskVerdictPanel.tsx#useVerdictEvidence': 'intel',
    'components/views/operations/useJointOpsPartners.ts#useJointOpsPartners': 'clearance',
    'components/views/personnel/settings/useNotificationSettings.ts#useNotificationSettings': 'form',
    'hooks/useActionRequired.ts#useActionRequiredFeed': 'hr',
    'hooks/useEvents.ts#useEventDetail': 'clearance',
    'hooks/useEvents.ts#useMonthEvents': 'clearance',
    // It hands its read to useCursorPages (placed above).
    'hooks/useEvents.ts#useEventList': 'clearance',
};

const FIVE = ['useRead', 'useFleetRead', 'useAllianceRead', 'useConsoleRead', 'useCursorPages'];
const FIVE_FILES = /\/(useRead|useFleetRead|useAllianceRead|useConsoleRead|useCursorPages)\.ts$/;
const ROOT = path.resolve(__dirname, '..');

interface Found { calls: number; asks: string[] }

function scan(): { calls: Map<string, Found>; hooks: Set<string> } {
    const calls = new Map<string, Found>();
    const hooks = new Set<string>();
    const files: string[] = [];
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
            const rel = `${dir}/${e.name}`;
            if (e.isDirectory()) walk(rel);
            else if (/\.tsx?$/.test(e.name)) files.push(rel);
        }
    };
    ['components', 'hooks', 'contexts'].forEach(walk);
    for (const rel of files) {
        const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        if (!FIVE.some((h) => text.includes(h)) && !text.includes('getStateSubset')) continue;
        const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const hookNamed = (n: ts.Node): string | null => {
            const name = ts.isFunctionDeclaration(n) ? n.name?.text
                : (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : undefined;
            return name !== undefined && /^use[A-Z]/.test(name) ? name : null;
        };
        const visit = (n: ts.Node, hook: string | null) => {
            const inside = hook ?? hookNamed(n);
            if (ts.isCallExpression(n)) {
                if (ts.isIdentifier(n.expression) && FIVE.includes(n.expression.text)) {
                    const name = n.expression.text;
                    const key = `${rel}#${name}`;
                    const at = calls.get(key) ?? { calls: 0, asks: [] };
                    at.calls += 1;
                    for (const arg of n.arguments) {
                        if (!ts.isObjectLiteralExpression(arg)) continue;
                        for (const p of arg.properties) if (ts.isPropertyAssignment(p) && p.name.getText() === 'query' && ts.isStringLiteralLike(p.initializer)) at.asks.push(p.initializer.text);
                    }
                    if (name === 'useFleetRead' && n.arguments.length > 3 && n.arguments[3].kind === ts.SyntaxKind.TrueKeyword && ts.isStringLiteralLike(n.arguments[0])) at.asks.push(n.arguments[0].text);
                    calls.set(key, at);
                }
                if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'getStateSubset' && inside !== null && !FIVE_FILES.test(`/${rel}`)) hooks.add(`${rel}#${inside}`);
            }
            ts.forEachChild(n, (c) => visit(c, inside));
        };
        visit(source, null);
    }
    return { calls, hooks };
}

const found = scan();

describe('every read is placed', () => {
    it('each call of the five read hooks, by file and count', () => {
        const now = Object.fromEntries([...found.calls].map(([k, v]) => [k, v.calls]).sort(([a], [b]) => (a < b ? -1 : 1)));
        const placed = Object.fromEntries(Object.entries(PLACES).map(([k, v]) => [k, v.calls]).sort(([a], [b]) => (a < b ? -1 : 1)));
        expect(now).toEqual(placed);
    });

    it('each other hook that reads a subset for itself', () => {
        expect([...found.hooks].sort()).toEqual(Object.keys(OTHER_HOOKS).sort());
    });

    it('a call that remembers is placed in, and only there', () => {
        const asks = Object.fromEntries([...found.calls].filter(([, v]) => v.asks.length > 0).map(([k, v]) => [k, [...v.asks].sort()]));
        const placed = Object.fromEntries(Object.entries(PLACES).filter(([, v]) => v.in !== undefined).map(([k, v]) => [k, [...(v.in ?? [])].sort()]));
        expect(asks).toEqual(placed);
    });

    it('each query ruled in is read by a page that marks it, and by nothing not ruled in', () => {
        const asked = [...new Set([...found.calls.values()].flatMap((v) => v.asks))].sort();
        expect(asked).toEqual(Object.keys(RULED_IN).sort());
    });

    it('what is not in says which family it is, and every call of a file is one or the other', () => {
        for (const [key, p] of Object.entries(PLACES)) {
            const left = p.calls - (p.in?.length ?? 0);
            expect([key, left > 0]).toEqual([key, p.out !== undefined]);
            if (p.out !== undefined) expect(Object.keys(FAMILIES)).toContain(p.out);
        }
        for (const family of Object.values(OTHER_HOOKS)) expect(Object.keys(FAMILIES)).toContain(family);
    });
});

describe('the families the owner excluded are out', () => {
    it.each([
        'intel_index', 'intel_bulletins', 'intel_advisories', 'intel_tasks', 'intel_subject', 'personnel_record', 'member_history', 'user_detail', 'hr',
        'people_casework', 'people_case', 'people_recruitment', 'people_interviews', 'people_onboarding', 'people_needs_you', 'member_casework', 'ban_appeal',
        'gov_cases', 'gov_case', 'gov_judgments', 'gov_judgment', 'gov_my_cases', 'finances', 'finance_position', 'finance_ledger', 'marketplace:shelf',
        'marketplace:contracts', 'qm_mine', 'qm_record', 'qm_queue', 'qm_overdue', 'qm_issuances', 'logistics_movements', 'logistics_supply', 'support_mine',
        'support_triage', 'access_asks', 'operations', 'operations_past', 'op_kit', 'fleet_calendar', 'fleet_readiness', 'fleet_hangar', 'fleet_loans', 'fleet_repairs',
        'alliance_board', 'alliance_strip', 'wiki', 'wiki_home', 'academy_catalogue', 'academy_records', 'academy_learning', 'academy_signoff', 'structure', 'audit_log',
    ])('%s', (query) => {
        expect(isRuledIn(query)).toBe(false);
    });
});
