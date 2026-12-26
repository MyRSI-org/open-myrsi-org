import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { americanSpellings } from './fixtures/britishSpelling';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// British spelling, held over Justice's copy. Every string Justice can put in front of someone (string literals, template
// pieces and JSX text) in its screens, its kit, its mode setting, its words and its server writers and readers (whose
// refusals reach the screen in their words). A log line is not a screen, and neither is a class name, a test id or an
// import path. Code comments are not strings and are not read. HelpView's Justice entry and the 16.0 changelog line are
// held rendered (tests/justiceHelp.test.tsx). The same over People Ops' new copy: its screens (every folder under it),
// the record's Requests, the wall, the console's People Ops set-up, its words and its v16 server writers and readers.
// HelpView's People Ops entry and its 16.0 line are held rendered (tests/peopleOpsHelp.test.tsx).
// =============================================================================

const ROOT = join(__dirname, '..');
const DIRS = ['components/views/government/justice', 'lib/db/government/justice', 'lib/db/government/reads/justice'];
const FILES = [
    'lib/justice.ts', 'lib/justiceReads.ts', 'components/views/admin/console/modules/JusticeModeSetting.tsx',
    'components/shared/ui/surface/StatementRow.tsx', 'components/shared/ui/surface/BenchCard.tsx',
];
const LOG_CALL = /^(console|log)\.(info|warn|error|debug|trace|log|fatal)$/;
const NOT_COPY_ATTR = /^(className|data-[\w-]+|id|htmlFor|key|role|type|name|icon|tone|variant|size)$/;

const PEOPLE_OPS_DIRS = ['components/views/peopleOps', 'components/views/admin/console/people/setup', 'lib/db/peopleOpsReads'];
const PEOPLE_OPS_FILES = [
    'lib/peopleOps.ts', 'lib/peopleOpsReads.ts', 'lib/departureWords.ts', 'lib/caseHandle.ts',
    'components/public/BanWall.tsx', 'components/public/banWallModel.ts',
    'components/views/personnel/record/RequestsTab.tsx', 'components/views/personnel/record/RequestSheet.tsx',
    'components/views/personnel/record/requestsModel.ts',
    'lib/db/hrCases.ts', 'lib/db/hrRecruitment.ts', 'lib/db/hrOnboarding.ts', 'lib/db/hrInterviews.ts', 'lib/db/transfers.ts',
    'lib/db/vetting.ts', 'lib/db/peopleOpsSetup.ts', 'lib/db/caseAccess.ts', 'lib/db/recusal.ts',
];

/** The listed files and every .ts / .tsx in the folders (each walked whole when `deep`). */
function filesOf(files: string[], dirs: string[], deep: boolean): string[] {
    const out = files.map((f) => join(ROOT, f));
    const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory() && deep) walk(join(d, e.name));
            else if (e.isFile() && /\.tsx?$/.test(e.name)) out.push(join(d, e.name));
        }
    };
    for (const d of dirs) walk(join(ROOT, d));
    return out;
}
const justiceFiles = () => filesOf(FILES, DIRS, false);

// The Academy's member screens (Learning, the Catalogue, the course page, the player and its dialog, their words), Home's
// My courses, the member relay and My notes' refusals.
const ACADEMY_MEMBER_DIRS = ['components/views/academy/learning', 'components/views/academy/course', 'components/views/academy/player', 'components/views/academy/record'];
// The Awards tab's certificates (Needs review) and Credentials' editor (the refresh interval).
const ACADEMY_MEMBER_FILES = [
    'components/views/home/widgets/MyCoursesWidget.tsx', 'hooks/useAcademyMemberRelay.ts', 'lib/db/academy/reads/learning.ts', 'lib/db/academy/notes.ts',
    'components/views/personnel/record/CertificationsSection.tsx', 'components/modals/CertificationModal.tsx',
];
// The Academy's staff screens: Courses and New course, the course workspace (Build, Run, Record) and the shell's view
// (its model holds the v15 tab ids, which are keys, not copy). Runs, the run, the verdict grid and people in flight;
// Instruction and Sign-off. Records and the training record.
const ACADEMY_STAFF_DIRS = [
    'components/views/academy/courses', 'components/views/academy/workspace', 'components/views/academy/runs',
    'components/views/academy/instruction', 'components/views/academy/signoff',
    'components/views/academy/records', 'components/views/academy/transcript',
];
const ACADEMY_STAFF_FILES = ['components/views/academy/shell/AcademyView.tsx'];
// Alliances' shell (its model holds the v15 tab ids, which are keys, not copy), its four kit parts and their words, the
// KitPreview block and the link writer. Relations, the partner record, the request page and their shared parts. The
// agreement and its terms. The Directory, Our face and the open web (with the face's words in lib/allianceFace.ts).
const ALLIANCES_DIRS = ['components/views/alliances/shell', 'components/views/alliances/shared',];
const ALLIANCES_FILES = [
    'components/shared/ui/surface/StandingWord.tsx', 'components/shared/ui/surface/ContactStain.tsx',
    'components/shared/ui/surface/FlowComb.tsx', 'components/shared/ui/surface/TermRow.tsx',
    'components/shared/ui/surface/allianceKitMeasure.ts',
    'lib/allianceLinks.ts', 'lib/allianceFace.ts',
];
// The Marketplace's v16 screens and their words. Admin › Modules' switches, the console client record's Trading record card,
// the bill editor and the craft card.
const MARKETPLACE_FILES = [
    'components/views/admin/console/modules/MarketplaceSwitches.tsx', 'components/views/admin/console/modules/marketplaceSwitchesModel.ts',
    'components/views/admin/console/people/ClientTradingCard.tsx', 'components/views/blueprints/CraftMaterials.tsx',
    'components/views/blueprints/craftCardModel.ts', 'components/views/blueprints/BillOfMaterialsDialog.tsx', 'components/views/blueprints/billEditorModel.ts',
];
const MARKETPLACE_DIRS = ['components/views/marketplace/listings', 'components/views/marketplace/contracts', 'components/views/marketplace/record', 'components/views/marketplace/shared', 'components/views/marketplace/shell', 'components/views/marketplace/org', 'components/views/marketplace/desk'];
// Help's report sheet, the feature ask, My reports, the rail and the browser's envelope, and the server's refusals. Member
// reports (the console's support page) and its lanes' landing. The portal's Help page and its answers, the billing ask, the
// operator's Billing queue and its checklist. The hub, its answers' words and the hub's model.
const HELP_DIRS = ['components/help/report', 'components/views/account', 'lib/capture', 'lib/db/support', 'components/views/admin/console/support',];
const HELP_FILES = ['hooks/useReportShortcut.ts', 'components/shared/ui/surface/StateRail.tsx', 'lib/support/envelope.ts', 'lib/support/myReports.ts', 'lib/support/triageLanes.ts', 'lib/support/billingAsk.ts', 'components/views/help/HelpHub.tsx', 'lib/help/answers.ts', 'lib/help/hubModel.ts',
    // The panel, house rules, the marks, the wiki fields and the portal's members answer.
    'components/help/HelpPanel.tsx', 'components/help/panel/houseRulesClient.ts', 'lib/help/panelModel.ts', 'lib/help/houseRules.ts',
    'lib/help/houseRuleScreens.ts', 'lib/db/support/houseRules.ts', 'components/help/HowItWorks.tsx',];

function notCopy(n: ts.Node, sf: ts.SourceFile): boolean {
    for (let c: ts.Node | undefined = n.parent; c && !ts.isSourceFile(c); c = c.parent) {
        if (ts.isImportDeclaration(c) || ts.isExportDeclaration(c)) return true;
        if (ts.isJsxAttribute(c)) return NOT_COPY_ATTR.test(c.name.getText(sf));
        if (ts.isCallExpression(c) && LOG_CALL.test(c.expression.getText(sf))) return true;
        // A table name handed to the client's .from(), like a column, is not copy.
        if (ts.isCallExpression(c) && /\.from$/.test(c.expression.getText(sf)) && c.arguments[0] === n) return true;
        if (ts.isFunctionLike(c) || ts.isBlock(c)) return false;
    }
    return false;
}

/** Every American spelling in a file's on-screen strings: `path:line  word`. */
function americanIn(file: string): string[] {
    const src = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: string[] = [];
    const visit = (n: ts.Node) => {
        if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n) || ts.isTemplateHead(n)
            || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && !notCopy(n, sf)) {
            const text = ts.isJsxText(n) ? n.getText(sf) : (n as ts.LiteralLikeNode).text;
            for (const w of americanSpellings(text)) {
                found.push(`${relative(ROOT, file).split(sep).join('/')}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  ${w}`);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

describe('British spelling', () => {
    it('the detector: American spellings as whole words, never a class name, a column, size or a British spelling', () => {
        expect(americanSpellings('The organization authorized it. Colors, a judgement, canceled, labeled, behavior.'))
            .toEqual(['organization', 'authorized', 'colors', 'judgement', 'canceled', 'labeled', 'behavior']);
        expect(americanSpellings('items-center organization_id text-center size resized prize citizen organisation colour judgment cancelled')).toEqual([]);
    });

    it("Justice's copy is British: every screen, the kit, the mode setting, the words and the server's refusals", () => {
        const files = justiceFiles();
        expect(files.length).toBeGreaterThan(30);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("People Ops' copy is British: every screen, the record's Requests, the wall, the set-up, the words and the server's refusals", () => {
        const files = filesOf(PEOPLE_OPS_FILES, PEOPLE_OPS_DIRS, true);
        expect(files.length).toBeGreaterThan(60);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("the Academy's member screens are British: Learning, the Catalogue, Home's My courses and their words", () => {
        const files = filesOf(ACADEMY_MEMBER_FILES, ACADEMY_MEMBER_DIRS, true);
        expect(files.length).toBeGreaterThanOrEqual(8);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("the Academy's staff screens are British: Courses, New course and the course workspace", () => {
        const files = filesOf(ACADEMY_STAFF_FILES, ACADEMY_STAFF_DIRS, true);
        expect(files.length).toBeGreaterThanOrEqual(10);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("Alliances' shell and kit are British: the shell, the four parts and their words, and the link writer", () => {
        const files = filesOf(ALLIANCES_FILES, ALLIANCES_DIRS, true);
        expect(files.length).toBeGreaterThanOrEqual(9);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("the Marketplace's v16 screens are British: Listings, a listing, List something, the contract, My contracts, the Trading record, Org trades and Reports, the switches, the bill and the craft card", () => {
        const files = filesOf(MARKETPLACE_FILES, MARKETPLACE_DIRS, true);
        expect(files.length).toBeGreaterThanOrEqual(32);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));

    it("Help's report screens are British: the sheet and its envelope, the feature ask, My reports, the rail and the server's refusals", () => {
        const files = filesOf(HELP_FILES, HELP_DIRS, true);
        expect(files.length).toBeGreaterThanOrEqual(20);
        expect(files.flatMap(americanIn)).toEqual([]);
    }, timeBudget(60_000));
});
