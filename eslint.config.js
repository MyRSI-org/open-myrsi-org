// Flat ESLint config (ESLint v9). Project is "type": "module" so this file is ESM.
//
// Type-aware rules (typescript-eslint's `recommendedTypeChecked`) are deliberately
// skipped to avoid the per-file cost of `parserOptions.project`. Revisit if/when we
// want `no-floating-promises`, `no-misused-promises`, etc.
//
// `no-explicit-any` and `no-non-null-assertion` are off in this baseline pack —
// the codebase has ~1,500 `: any` annotations concentrated in api/actions/* and
// lib/db/*. A future pack should flip them on after a focused cleanup sweep.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintReact from '@eslint-react/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import unusedImports from 'eslint-plugin-unused-imports';
import globals from 'globals';
import noColourLiterals from './eslint-rules/no-colour-literals.js';
import noErrorToastInDialog from './eslint-rules/no-error-toast-in-dialog.js';

/** The local rules, one plugin object for every block that names it (flat config refuses two different `myrsi`). */
const myrsiPlugin = { rules: { 'no-colour-literals': noColourLiterals, 'no-error-toast-in-dialog': noErrorToastInDialog } };

/**
 * v16 Foundation 00 — the colour-literal ratchet ledger.
 *
 * Files inside the guarded paths that still carry palette / hex / rgb() / white-black / keyword
 * literals (the whole-tree tally names the next clean directory to add). They are EXCLUDED from
 * the rule until their module session either migrates them to the token layer or records a literal
 * as a deliberate exception (inline disable with the reason, as a colour that is data is) — the
 * pre-pack keeps (per-module demo palette, roadmap lane accents, the Discord button) are that
 * session's call, not this ledger's. A new file in a guarded path is guarded from its first line.
 * Cleaning a file ⇒ delete its line here in the same change — tests/colourLiteralLint.test.ts
 * fails on an entry that is already clean or outside the scope, so an exclusion cannot outlive its
 * reason.
 *
 * Deliberate exceptions carry an inline `eslint-disable-next-line` with the reason instead
 * (the board's saved element colours and the parody site's two pinks — the set
 * tests/colourLiteralLint.test.ts pins with inline directives switched off), so a NEW literal
 * in those files is still caught and `--report-unused-disable-directives` retires the note the
 * day the line goes.
 */
/** Nothing is excused. */
export const COLOUR_LITERAL_LEDGER = [];

/**
 * The paths the colour-literal rule guards: the whole client tree but the app roots (when its last v15 screens moved onto the
 * tokens). What is left of the old palette is the ledger above; a colour that IS data (an element's saved colour on the
 * operation's board) stays on a disable with its reason, listed in tests/colourLiteralLint.test.ts.
 */
export const COLOUR_LITERAL_GUARDED_PATHS = [
    'components/**/*.{ts,tsx}',
    'contexts/**/*.{ts,tsx}',
    'hooks/**/*.{ts,tsx}',
    'services/**/*.{ts,tsx}',
];

/**
 * The legacy parts still alive, each with what replaces it. No new file imports one: the `v16/legacy-parts` blocks at the end
 * of this file refuse it at error across the client tree (a direct import, or the name through the kit barrel), and
 * LEGACY_IMPORT_LEDGER names the files that still do, each with the parts it may keep. The ledger only shrinks: whoever moves
 * a file off a part may delete that part (or the file's line) here, and the next freeze prunes what is left.
 * tests/legacyImportRatchet.test.ts fails on a file not listed that imports one, or a listed file that imports a part it is
 * not listed with (dynamic imports included, which this rule cannot see), and on any entry outside its frozen copy; an entry
 * that no longer imports its part is never a failure. Every spelling the resolver accepts is refused: relative or through the
 * '@/' alias (tsconfig paths, the vite alias), with or without the file's extension (allowImportingTsExtensions), the barrel
 * as its folder, 'folder/' or 'folder/index[.ts]'. One blind spot is left to that census: './Skeleton' inside
 * components/shared/ui/, so that a kit surface/Skeleton stays importable as './Skeleton' from surface/.
 */
const LEGACY_EXT = '(\\.[jt]sx?)?';
const LEGACY_BARREL = `(^|/)shared/ui(/|/index${LEGACY_EXT})?$|^\\./ui(/|/index${LEGACY_EXT})?$`;
/** A legacy part's own file: `tail` from anywhere, `sibling` as './sibling' beside it; each with or without its extension. */
const legacyFile = (tail, sibling) => `(^|/)${tail}${LEGACY_EXT}$${sibling ? `|^\\./${sibling}${LEGACY_EXT}$` : ''}`;
export const LEGACY_PARTS = {
    BottomSheet: { replacement: "the kit Modal (a sheet under md), or the kit ModelessSheet for a sheet beside the page", patterns: [{ regex: legacyFile('shared/ui/BottomSheet', 'BottomSheet') }] },
    Skeleton: { replacement: 'the kit Skeleton (shared/ui/surface/Skeleton)', patterns: [{ regex: legacyFile('shared/ui/Skeleton') }] },
    EmptyState: {
        replacement: 'the kit EmptyNote, or the kit ReadFailed for a read that failed',
        patterns: [{ regex: legacyFile('shared/ui/EmptyState', 'EmptyState') }, { regex: LEGACY_BARREL, importNames: ['EmptyState'] }],
    },
    StatusBadge: {
        replacement: 'the kit Chip with `dot`, its words and hue from subscriptionChip (portal/admin/ui/planChips)',
        patterns: [{ regex: legacyFile('shared/ui/StatusBadge', 'StatusBadge') }, { regex: LEGACY_BARREL, importNames: ['StatusBadge', 'SubscriptionStatus'] }],
    },
    TierBadge: {
        replacement: 'the kit Chip, its words and hue from tierChip (portal/admin/ui/planChips)',
        patterns: [{ regex: legacyFile('shared/ui/TierBadge', 'TierBadge') }, { regex: LEGACY_BARREL, importNames: ['TierBadge'] }],
    },
    ImageInput: { replacement: 'the kit ImageField', patterns: [{ regex: legacyFile('common/ImageInput', 'ImageInput') }] },
};

/** The files that still import a legacy part. Delete a part the day its file moves off it; never add one. */
export const LEGACY_IMPORT_LEDGER = {
};

/** Where the ratchet holds: the client tree (lib/ is left out: its own no-restricted-imports blocks would be replaced). */
export const LEGACY_IMPORT_GUARDED_PATHS = [...COLOUR_LITERAL_GUARDED_PATHS, '*.tsx'];

/** The rule's options for a file allowed `keep` (none for a new file). */
export const legacyImportBans = (keep = []) => ({
    patterns: Object.entries(LEGACY_PARTS)
        .filter(([part]) => !keep.includes(part))
        .flatMap(([part, { replacement, patterns }]) => patterns.map((p) => ({
            ...p,
            message: `${part} is a legacy part: use ${replacement} (PRIM-06; LEGACY_IMPORT_LEDGER in eslint.config.js only shrinks).`,
        }))),
});

/**
 * v16 Foundation 07a — what an uplift step (or the step registry) may not import; see the
 * "uplift-steps-use-the-handle" blocks below. `toLibDb` is the relative path from the linted
 * file's directory to lib/db/ ('../../' from lib/db/uplift/steps/, '../' from lib/db/uplift/).
 */
export const UPLIFT_STEP_BANS = (toLibDb) => {
    const up = toLibDb.replace(/\./g, '\\.');
    const message = 'An uplift step reaches the database only through the handle the runner injects (ctx.db / ctx.write — lib/db/uplift/context.ts), never the service client or a lib/db helper.';
    return {
        paths: [
            { name: '@supabase/supabase-js', allowTypeImports: true, message },
            { name: 'node:module', message },
            { name: 'module', message },
        ],
        patterns: [
            // lib/db/<anything> outside lib/db/uplift/ (common, notifications, duty, users, …)
            { regex: `^${up}(?!uplift/|\\.\\./)`, message },
            // the lib/db barrel, and lib/db/… reached through lib/
            { regex: `^${up}\\.\\./db(\\.[jt]s)?(/|$)`, message },
            // api/** and server.ts
            { regex: `^${up}\\.\\./\\.\\./(api|server)(/|\\.|$)`, message },
            // the service client and lib/db, however they are reached
            { regex: '(^|/)supabaseServer(\\.[jt]s)?$', message },
            { regex: '(^|/)lib/db(\\.[jt]s)?(/|$)', message },
            { regex: '(^|/)db/common(\\.[jt]s)?$', message },
        ],
    };
};

/**
 * v16 Foundation 04 — the treasury desk's writers in lib/db/finances.ts, as the lib/db barrel
 * exposes them; see the "op-side-never-reaches-the-treasury" blocks below.
 */
export const TREASURY_DESK_WRITERS = ['transferFunds', 'approveLedgerEntry', 'rejectLedgerEntry', 'reverseLedgerEntry', 'recordAdjustment', 'withdrawOwnLedgerEntry'];
const OP_SIDE_TREASURY_MESSAGE = 'The operation side may not reach a treasury writer. Settling, ledger posting and the desk\'s verdicts are finance:* actions (api/actions/finances.ts), which the op-owner bypass cannot reach.';
const MARKETPLACE_MONEY_MESSAGE = 'The Marketplace writes money in one place: lib/db/marketplace/money.ts. Call it; never import the ledger spine here.';
const FLEET_MONEY_MESSAGE = 'Fleet writes money in one place: lib/db/fleetMoney.ts. Call it; never import the ledger spine here.';
/** Fleet's money ban beyond the static import: a dynamic import() of a money writer, and a direct write to a treasury table. */
const FLEET_MONEY_SYNTAX = [
    {
        selector: "ImportExpression[source.value=/(^|\\/)(ledgerSpine|settlement|finances)(\\.[jt]s)?$/]",
        message: `${FLEET_MONEY_MESSAGE} A dynamic import() is held too.`,
    },
    {
        selector: "CallExpression[callee.property.name=/^(insert|upsert|update|delete)$/][callee.object.callee.property.name='from'][callee.object.arguments.0.value=/^treasury_/]",
        message: `${FLEET_MONEY_MESSAGE} A treasury table is never written here.`,
    },
    {
        selector: "CallExpression[callee.property.name='rpc'][arguments.0.value=/^(finance|treasury)_/]",
        message: `${FLEET_MONEY_MESSAGE} A finance or treasury database function is never called here.`,
    },
];
/** The member money writers in lib/db/finances.ts, as the lib/db barrel exposes them (Fleet's ban holds them too). */
const MEMBER_MONEY_WRITERS = ['submitWithdrawal', 'submitDeposit'];
/** The same three selectors for the Marketplace's ban, in its own words. */
const MARKETPLACE_MONEY_SYNTAX = FLEET_MONEY_SYNTAX.map((s) => ({ selector: s.selector, message: s.message.replace(FLEET_MONEY_MESSAGE, MARKETPLACE_MONEY_MESSAGE) }));
const REQUEST_MONEY_MESSAGE = 'Requests write money in one place: lib/db/requestFee.ts (money-7, the fee of a completed job). Call it; never import the ledger spine here.';
/** The same three selectors for the Requests ban, in its own words. */
const REQUEST_MONEY_SYNTAX = FLEET_MONEY_SYNTAX.map((s) => ({ selector: s.selector, message: s.message.replace(FLEET_MONEY_MESSAGE, REQUEST_MONEY_MESSAGE) }));
/**
 * The request fee's writers, as the op side could reach them: lib/db/requestFee.ts's own (bookRequestFee) and the two
 * request writers that book it at completion (lib/db/requests.ts, re-exported by the lib/db barrel).
 */
const REQUEST_FEE_WRITERS = ['bookRequestFee', 'updateRequestStatus', 'completeRequest'];
/** The op side's money ban beyond the static import: Fleet's three selectors, the request fee's module held too, in its words. */
const OP_SIDE_MONEY_SYNTAX = FLEET_MONEY_SYNTAX.map((s) => ({
    selector: s.selector.replace('(ledgerSpine|settlement|finances)', '(ledgerSpine|settlement|finances|requestFee)'),
    message: s.message.replace(FLEET_MONEY_MESSAGE, OP_SIDE_TREASURY_MESSAGE),
}));
/**
 * A const so a later block over part of lib/db that needs one more selector (v16/search-never-writes-money) carries these
 * too: rule options do not merge across blocks, so a block that set its own list would drop them there.
 */
const DATA_LAYER_SYNTAX_BANS = [
    {
        selector: "CallExpression[callee.property.name='select'] > Literal.arguments[value=/\\*/]",
        message: "No wildcard selects. List explicit, minimal columns — `.select('*')` and embedded `(*)` are forbidden in the data layer (data-minimisation + security-first).",
    },
    {
        selector: "CallExpression[callee.property.name='select'][arguments.length=0]",
        message: "No implicit select-all. `.select()` with no argument returns every column — pass an explicit column list.",
    },
    {
        // Inline template-literal selects, e.g. .select(`...*...`). The
        // Literal selectors above only see string literals; this catches
        // a `*` (bare or embedded `(*)`) inside a template passed straight
        // to .select(). Const-built selects (.select(SOME_CONST)) still
        // can't be AST-checked — keep those wildcard-free by review.
        selector: "CallExpression[callee.property.name='select'] > TemplateLiteral TemplateElement[value.raw=/\\*/]",
        message: "No wildcard in a template-literal select. Embed an explicit column list — `*` / embedded `(*)` are forbidden in the data layer.",
    },
    {
        // URL-injection guard (mirrors the no-wildcard rule). A *_url / *_urls
        // column written DIRECTLY from a request-payload field
        // (data./input./payload./updates./reportData./profileData./body.) must
        // first pass through an approved sanitizer — sanitizePublicLinkUrl for
        // navigable links, sanitizeImageUrl / sanitizeImageUrlOrLocalPath for
        // image src. This is the recurring "sanitized on one field, forgotten on
        // the sibling" class found by the URL sweep. System-sourced writes
        // (Discord avatar, UEX catalog, in-memory maps, read-backs) read from
        // other identifiers and are intentionally not matched.
        selector: "Property[key.name=/_urls?$/][value.object.name=/^(data|input|payload|updates|reportData|profileData|body)$/]",
        message: "URL column written straight from a request payload — wrap it in sanitizePublicLinkUrl (links) or sanitizeImageUrl/sanitizeImageUrlOrLocalPath (images) at the write path, like its sibling columns.",
    },
    {
        selector: "AssignmentExpression[left.property.name=/_urls?$/][right.object.name=/^(data|input|payload|updates|reportData|profileData|body)$/]",
        message: "URL column assigned straight from a request payload — wrap it in sanitizePublicLinkUrl (links) or sanitizeImageUrl (images) at the write path.",
    },
    {
        // Config-blob URL fields (camelCase) persisted verbatim from the incoming
        // config object — the heroCard / branding / openGraph class. Must be
        // sanitized before upsert, like backgroundImageUrl in updateHeroCardConfig.
        selector: "Property[key.name=/Url$/] > MemberExpression[object.name='config']",
        message: "Config URL field persisted straight from the incoming config blob — wrap it in sanitizePublicLinkUrl (links) or sanitizeImageUrl (images) before upsert, like backgroundImageUrl in updateHeroCardConfig.",
    },
];

const SEARCH_MONEY_MESSAGE = 'A search writes nothing: never import a money writer (the ledger spine, settlement, the treasury desk) into lib/db/search.';

export default [
    // -------------------------------------------------------------------------
    // Ignores
    // -------------------------------------------------------------------------
    {
        ignores: [
            'dist/**',
            'dist-server/**',
            'node_modules/**',
            'legacy-portal/**',
            'supabase-reports/**',
            'coverage/**',
            '.vite/**',
            // Vite serves /public/ as static assets; not part of the TS compile.
            // Includes pwa-init.js, generated SW, etc. — ESM/browser globals don't
            // apply uniformly here.
            'public/**',
            // Design-tool output, not app source and never bundled. It arrived carrying
            // 136 no-undef/no-empty errors, which under `--max-warnings 0` failed `npm
            // run lint` for the whole repo — a build gate broken by a file the build does
            // not use. Ignored rather than fixed, because linting someone else's
            // generated design pack to our rules is not a goal. If a design pack ever
            // becomes real source, lint it then.
            'manage-portal-designpack/**',
            // Same class: the v16 handoff pack (design references, never bundled).
            'design_handoff_v16/**',
            // Arrived carrying 544 no-undef/no-empty errors that made `npm run lint` red
            // for the whole repo.
            'v16-designs-pack/**',
            // Claude Code's own scratch directory: gitignored, tool-generated,
            // never bundled. Saved workflow scripts there are fragments with top-level
            // `return`, which is a PARSE error — one stray file failed `npm run lint` for
            // the whole repo. Same call as the design pack above: not our source, not linted.
            '.claude/**',
        ],
    },

    // -------------------------------------------------------------------------
    // Base layer — applies to all linted files
    // -------------------------------------------------------------------------
    js.configs.recommended,
    {
        rules: {
            eqeqeq: ['error', 'always', { null: 'ignore' }],
            'no-var': 'error',
            'prefer-const': 'error',
            // Empty catch is allowed only when the block contains a comment
            // explaining why — `no-empty` treats commented blocks as non-empty.
            'no-empty': ['error', { allowEmptyCatch: false }],
        },
    },

    // -------------------------------------------------------------------------
    // TypeScript layer — non-type-checked recommended config
    // -------------------------------------------------------------------------
    ...tseslint.configs.recommended.map((cfg) => ({
        ...cfg,
        files: ['**/*.{ts,tsx}'],
    })),
    {
        files: ['**/*.{ts,tsx}'],
        plugins: { 'unused-imports': unusedImports },
        rules: {
            // `no-explicit-any`: ~861 annotations + ~198 `as any` casts.
            //
            // Re-enabling means proper type authoring at three trust
            // boundaries: per-action RPC payload interfaces (16 files,
            // ~340 sites), Supabase row types for the 49 mappers in
            // lib/db/mappers.ts, and lib/db function param types
            // (~150-200 sites). That's a multi-week refactor project,
            // not lint-config work.
            //
            // Until that project lands, the rule stays off. The
            // `unused-imports/no-unused-imports` rule (Pack 10) still
            // catches dead-import bugs even with `any` allowed.
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-non-null-assertion': 'error',
            'no-unused-vars': 'off',
            // unused-imports plugin: gives us the autofix for unused IMPORTS
            // (typescript-eslint's rule doesn't autofix). The autofix in this
            // pack already swept ~88 unused imports out cleanly.
            //
            // The companion rule for unused vars/args (~86 residual sites: stale
            // destructured locals from refactors, unused callback args, dead
            // helper functions in DashboardView/UnifiedCaseFileView etc.) is
            // OFF for now — those need individual judgment per site (delete
            // dead code vs. prefix with _ vs. keep for readability) which is
            // its own focused cleanup pass.
            '@typescript-eslint/no-unused-vars': 'off',
            'unused-imports/no-unused-imports': 'error',
            'unused-imports/no-unused-vars': 'off',
            // -- Other TS rule tweaks --
            // TS handles undeclared vars; the base rule false-positives on TS-only syntax.
            'no-undef': 'off',
            // `@typescript-eslint/no-empty-object-type`: triggers on `{}` interfaces;
            // allow for now (only 2 sites).
            '@typescript-eslint/no-empty-object-type': 'off',
            // `@typescript-eslint/no-unused-expressions`: 2 sites; allow void short-circuits.
            '@typescript-eslint/no-unused-expressions': 'off',
        },
    },

    // -------------------------------------------------------------------------
    // React layer — @eslint-react (the maintained "ESLint React" project).
    // Replaces eslint-plugin-react, which has no ESLint 10 release. We use the
    // `recommended-typescript` preset (non-type-checked TS variant — type-aware
    // rules are deliberately skipped, see top of file). Scoped to .tsx so server
    // .ts files aren't linted as React. The companion
    // `disable-conflict-eslint-plugin-react-hooks` preset turns off @eslint-react's
    // hook rules that overlap the official eslint-plugin-react-hooks kept below,
    // so violations aren't double-reported.
    // -------------------------------------------------------------------------
    {
        files: ['**/*.tsx'],
        ...eslintReact.configs['recommended-typescript'],
    },
    {
        files: ['**/*.tsx'],
        ...eslintReact.configs['disable-conflict-eslint-plugin-react-hooks'],
    },
    {
        // Keep the official eslint-plugin-react-hooks as the SOLE exhaustive-deps
        // source (its existing eslint-disable directives document each intentional
        // omission — see the React Hooks layer below). @eslint-react ships its own
        // exhaustive-deps which would double-report those documented sites, so turn
        // it off here; the official rule below still enforces deps at 'error'.
        files: ['**/*.{ts,tsx}'],
        rules: { '@eslint-react/exhaustive-deps': 'off' },
    },

    // -------------------------------------------------------------------------
    // Non-null assertion overrides
    // -------------------------------------------------------------------------
    // Two cluster files use `!` structurally — FleetOrgChart's chart renderer
    // discriminates LayoutNode by `type` field at runtime but the type isn't
    // expressed as a discriminated union; OpExecutionTab does similar. Tests
    // use `!` freely on test fixtures. File-level override avoids 49 inline
    // suppressions and leaves the rule's signal on the rest of the codebase.
    {
        // The non-null-assertion rule is most useful on COMPONENT code where
        // sloppy `!` usage hides legitimate null cases. The exemption list
        // below covers two categories:
        //
        //   1. api/** + lib/** + tests/** + App.tsx — `!` here is at trust
        //      boundaries (env vars asserted at boot, Supabase row narrows
        //      after select, test fixtures, SSR-injected globals). These
        //      assertions are deliberate.
        //
        //   2. Specific component files where `!` is structural — chart
        //      renderers narrowing discriminated unions by runtime type
        //      field, post-filter type-narrowing chains, modal wrappers
        //      that have already guarded their input prop.
        //
        // The rule fires on any *new* file or any file not in this list, so
        // sloppy `!` use in fresh code still gets caught at PR time. The
        // exemption list should not grow — when adding new code, prefer
        // proper narrowing.
        files: [
            'App.tsx',
            'api/**/*.{ts,tsx}',
            'lib/**/*.{ts,tsx}',
            'tests/**/*.{ts,tsx}',
            'contexts/HIDPTTContext.tsx',
            'hooks/useTableControls.ts',
            'components/modals/hr/ScheduleInterviewModal.tsx',
            'components/portal/sections/AdminMarketplaceTab.tsx',
            'components/ui/RadioWidget.tsx',
            'components/views/admin/AdminMemberManagement.tsx',
            // The tactical board, moved as is out of the retired Command & Signals tab.
            'components/views/operations/board/TacticalBoard.tsx',
            'components/views/quartermaster/AdjustStockDialog.tsx',
            'components/views/tools/ExternalToolsView.tsx',
            'components/views/tools/RadioControlView.tsx',
            'components/views/warehouse/modals/WhAdjustStockDialog.tsx',
        ],
        rules: {
            '@typescript-eslint/no-non-null-assertion': 'off',
        },
    },

    // -------------------------------------------------------------------------
    // React Hooks layer — keep strict; existing eslint-disable directives are honored
    // -------------------------------------------------------------------------
    {
        files: ['**/*.{ts,tsx}'],
        plugins: { 'react-hooks': reactHooks },
        rules: {
            ...reactHooks.configs.recommended.rules,
            // `exhaustive-deps`: ON at 'error' as of the audit completion
            // (172 → 0 warnings across 13 commits). The audit added missing
            // deps, wrapped producers in useCallback, and wrapped conditional
            // `?:[]` fallbacks in useMemo to stabilise downstream identity.
            // The remaining intentional omissions each carry an
            // `// eslint-disable-next-line react-hooks/exhaustive-deps --
            // <reason>` directive at the site documenting why the omission
            // is safe. Common reason patterns:
            //   - "intentional whole-object omission" — effects keyed on
            //     specific subfields where a whole-object dep would
            //     over-trigger.
            //   - "form reset only on isOpen / id flip" — adding the prop
            //     fields would clobber user input on realtime row updates.
            //   - "loads once on mount" — producer fns defined inline that
            //     close over current state at call time.
            //   - "interval-driven tick re-eval" — memos where a tick state
            //     drives Date.now()-based timer re-evaluation.
            //   - "ref cleanup snapshot" — refs read in effect cleanup that
            //     intentionally use the live ref at unmount.
            // When a new violation appears, treat it as a real bug unless
            // you can write the reason in one line at the call site.
            'react-hooks/exhaustive-deps': 'error',
            // `rules-of-hooks`: KEEP ON — real production-crash detector.
        },
    },

    // -------------------------------------------------------------------------
    // React Refresh layer — Vite HMR safety
    // -------------------------------------------------------------------------
    {
        files: ['**/*.tsx'],
        plugins: { 'react-refresh': reactRefresh },
        rules: {
            'react-refresh/only-export-components': [
                'warn',
                { allowConstantExport: true },
            ],
        },
    },
    {
        // Context and hook modules legitimately export multiple things alongside
        // their hook/provider — disable the HMR-only-components rule here.
        // Also scoped off for a handful of view files that ship constants/utils
        // alongside their component (BootSplash boot stages, PricingPlans tier resolvers, PortalContext
        // outside the /contexts/ root). These exports are stable; HMR
        // incompatibility is theoretical.
        files: [
            'contexts/**/*.tsx',
            'hooks/**/*.{ts,tsx}',
            '**/*Context.tsx',
            'components/portal/PricingPlans.tsx',
            'components/shared/BootSplash.tsx',
        ],
        rules: {
            'react-refresh/only-export-components': 'off',
        },
    },

    // -------------------------------------------------------------------------
    // Globals — Node for server-side, browser for client-side
    // -------------------------------------------------------------------------
    {
        files: [
            'api/**/*.{ts,tsx}',
            'lib/**/*.{ts,tsx}',
            'scripts/**/*.{js,mjs,ts}',
            'server.ts',
            '*.config.{js,ts,mjs,cjs}',
            'eslint.config.js',
        ],
        languageOptions: {
            globals: { ...globals.node },
        },
    },
    {
        files: [
            'components/**/*.{ts,tsx}',
            'contexts/**/*.{ts,tsx}',
            'hooks/**/*.{ts,tsx}',
            'services/**/*.{ts,tsx}',
            '*.tsx',
            'ClaimDomain.tsx',
            'DashboardApp.tsx',
            'CustomerPortalApp.tsx',
            'LandingPage.tsx',
        ],
        languageOptions: {
            globals: { ...globals.browser },
        },
    },

    // -------------------------------------------------------------------------
    // Shared modules (run in both Node and browser contexts)
    // -------------------------------------------------------------------------
    {
        files: ['types.ts', 'index.tsx'],
        languageOptions: {
            globals: { ...globals.browser, ...globals.node },
        },
    },

    // -------------------------------------------------------------------------
    // Tests overlay — vitest globals
    // -------------------------------------------------------------------------
    {
        files: ['tests/**/*.{ts,tsx}'],
        languageOptions: {
            globals: {
                ...globals.node,
                ...globals.browser,
                describe: 'readonly',
                it: 'readonly',
                test: 'readonly',
                expect: 'readonly',
                beforeAll: 'readonly',
                beforeEach: 'readonly',
                afterAll: 'readonly',
                afterEach: 'readonly',
                vi: 'readonly',
            },
        },
    },

    // -------------------------------------------------------------------------
    // no-console ratchet — server areas fully migrated to the lib/log.ts
    // structured logger. Locking these globs prevents regression to raw
    // console.*. Scope is deliberately limited to the fully-migrated,
    // server-only directories: the RPC action handlers and the DB layer.
    // Broader globs still hold intentional console.* — the billing-critical
    // files pending their dedicated PR, the service-worker emit (api/sw.ts
    // ships console.* as browser code), and isomorphic/client modules
    // (lib/ai.ts, lib/audioCache.ts) that must not import the Node logger.
    // Expand this list as those areas migrate.
    // -------------------------------------------------------------------------
    {
        files: ['api/actions/**/*.ts', 'lib/db/**/*.ts'],
        rules: {
            'no-console': 'error',
        },
    },

    // -------------------------------------------------------------------------
    // The auth boundary (api/actions/**) and the ENTIRE data layer (lib/db/**) are
    // now typed: RPC payload interfaces, Supabase row types (lib/db/mappers.ts +
    // rows.ts), function params, row mappers, and query results. any-freedom is
    // enforced across both to prevent backsliding. getAllSettings, the last
    // holdout, now returns a typed SettingsBlob. The rule stays globally 'off'
    // (see above) — the ~800 sites in components/contexts/hooks are a separate,
    // larger effort.
    // -------------------------------------------------------------------------
    {
        files: ['api/actions/**/*.ts', 'lib/db/**/*.ts'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',
        },
    },

    // -------------------------------------------------------------------------
    // Data-access guard — NO WILDCARD / IMPLICIT SELECTS in the data layer.
    // Enforces the data-minimisation + security-first standard: every DB read
    // must list explicit, minimal, consumed columns. `.select('*')`, embedded
    // `(*)`, and arg-less `.select()` (which returns every column) are forbidden
    // across lib/db + api. A column string that contains `*` anywhere is
    // rejected. Selects built from a `: string`-typed const / template (e.g.
    // USER_SELECT_QUERY) are NOT caught by these AST selectors — those must be
    // kept wildcard-free by review.
    // -------------------------------------------------------------------------
    {
        files: ['lib/db/**/*.{ts,tsx}', 'api/**/*.{ts,tsx}'],
        rules: {
            'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS],
        },
    },

    // -------------------------------------------------------------------------
    // v16 Foundation 07a — an uplift step reaches the database ONLY through the
    // handle the runner injects (lib/db/uplift/context.ts guardDb: reads only in
    // plan(), presence and the last-seen column banned, the runner's tables
    // unwritable). A step that imported the service client, or any lib/db helper
    // (getDutyBoard reads presence; most helpers write), would step around every
    // one of those guards — and a dry-run would write. So a step file, and the
    // registry that imports them, may not import: the service client
    // (supabaseServer), lib/db/common, the lib/db barrel, any lib/db/* module
    // outside lib/db/uplift/, api/** or server.ts, supabase-js itself (type imports
    // aside), or node:module (createRequire); nor touch `fetch` / `process` /
    // `globalThis` / `require`. The patterns match the RAW specifier, so they are
    // written per directory depth (UPLIFT_STEP_BANS below). Dynamic `import()` and
    // anything reached transitively are the import-closure walk's
    // (tests/upliftRegistryParity.test.ts), which also proves this block bites and
    // that the lib/db rules above still apply here: this block sets only rules no
    // other block configures, so it cannot replace their options.
    // -------------------------------------------------------------------------
    ...[
        { files: ['lib/db/uplift/steps/*.ts'], toLibDb: '../../' },
        { files: ['lib/db/uplift/registry.ts'], toLibDb: '../' },
    ].map(({ files, toLibDb }) => ({
        name: `v16/uplift-steps-use-the-handle (${files[0]})`,
        files,
        rules: {
            'no-restricted-imports': ['error', UPLIFT_STEP_BANS(toLibDb)],
            'no-restricted-globals': ['error',
                ...['fetch', 'process', 'globalThis', 'require'].map((name) => ({
                    name,
                    message: 'An uplift step reaches the database only through ctx.db / ctx.write (lib/db/uplift/context.ts).',
                })),
            ],
        },
    })),

    // -------------------------------------------------------------------------
    // v16 Foundation 04 — the operation side never reaches a money writer.
    // Every `operation:*` action passes the op-owner bypass (api/services.ts): the
    // op's creator reaches it with no permission at all. So the treasury's writers
    // — the spine (lib/db/ledgerSpine.ts), settlement (lib/db/settlement.ts) and the
    // desk's own (lib/db/finances.ts: transfers, approve, reject, reverse, adjust) —
    // live behind `finance:*` actions only, and the op handlers and the op data
    // layer may not import them. api/actions/operations.ts reads the lib/db barrel,
    // which re-exports lib/db/finances.ts for the finance handlers, so there the
    // desk's writers are banned by NAME as barrel members (no-restricted-properties
    // covers `db.x`, `db['x']` and destructuring, under any alias). A NAMED import
    // of them from the barrel is not caught: banning names there with importNames
    // would also flag the file's own `import * as db`. lib/db.ts is listed for the
    // spine and settlement only (`export * from` through the barrel is an import to
    // this rule; its finances re-export is the finance handlers' path). The pure
    // planner (lib/settlementPlan.ts) is not a writer and stays importable. Proven
    // against the real config by tests/opSideImportBan.test.ts. No other block
    // configures no-restricted-imports or no-restricted-properties for these
    // files; rule options do not merge across blocks, so a later one would
    // replace these.
    // -------------------------------------------------------------------------
    {
        name: 'v16/op-side-never-reaches-the-treasury',
        // The split's basis is read by the op side (the operation detail), so its two modules are held too.
        files: ['api/actions/operations.ts', 'lib/db/ops.ts', 'lib/db/splitBasis.ts', 'lib/operations/splitBasis.ts'],
        rules: {
            // The request fee's module too (a fee is money, booked only by a request's completion).
            'no-restricted-imports': ['error', {
                patterns: [{
                    regex: '(^|/)(ledgerSpine|settlement|finances|requestFee)(\\.[jt]s)?$',
                    message: OP_SIDE_TREASURY_MESSAGE,
                }],
            }],
            'no-restricted-properties': ['error',
                ...[...TREASURY_DESK_WRITERS, ...REQUEST_FEE_WRITERS].map((property) => ({ property, message: OP_SIDE_TREASURY_MESSAGE })),
            ],
        },
    },
    // The same ban for a dynamic import(), a direct treasury write and a finance or treasury database function.
    {
        name: 'v16/op-side-never-reaches-the-treasury (syntax, the data layer)',
        files: ['api/actions/operations.ts', 'lib/db/ops.ts', 'lib/db/splitBasis.ts'],
        rules: { 'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS, ...OP_SIDE_MONEY_SYNTAX] },
    },
    {
        name: 'v16/op-side-never-reaches-the-treasury (syntax, lib/operations)',
        files: ['lib/operations/splitBasis.ts'],
        rules: { 'no-restricted-syntax': ['error', ...OP_SIDE_MONEY_SYNTAX] },
    },
    {
        name: 'v16/op-side-never-reaches-the-treasury (the lib/db barrel)',
        files: ['lib/db.ts'],
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [{
                    regex: '(^|/)(ledgerSpine|settlement)(\\.[jt]s)?$',
                    message: OP_SIDE_TREASURY_MESSAGE,
                }],
            }],
        },
    },

    // -------------------------------------------------------------------------
    // The Marketplace writes money through ONE call site. Among its server files (the handlers, v15's writers and
    // lib/db/marketplace/**) only lib/db/marketplace/money.ts may import the ledger spine, so every Marketplace line
    // goes through moneyLineFor's one table, on the acting org's own books, never confirmed. Beside the operation
    // ban above, unchanged. No other block configures no-restricted-imports for these files (rule options do not
    // merge across blocks). Proven against the real config by tests/marketplaceMoneyCallSite.test.ts.
    // -------------------------------------------------------------------------
    {
        name: 'v16/marketplace-money-has-one-call-site',
        files: ['api/actions/marketplace.ts', 'lib/db/marketplace.ts', 'lib/db/marketplace/**/*.ts'],
        ignores: ['lib/db/marketplace/money.ts'],
        rules: {
            // Nor settlement, nor the desk's or a member's writers off the lib/db barrel (the gap Fleet's ban closed too).
            'no-restricted-imports': ['error', {
                patterns: [{
                    regex: '(^|/)(ledgerSpine|settlement|finances)(\\.[jt]s)?$',
                    message: MARKETPLACE_MONEY_MESSAGE,
                }],
            }],
            'no-restricted-properties': ['error',
                ...[...TREASURY_DESK_WRITERS, ...MEMBER_MONEY_WRITERS].map((property) => ({ property, message: MARKETPLACE_MONEY_MESSAGE })),
            ],
            // A dynamic import, a treasury write or a finance function; the data layer's own list rides along (options do not merge).
            'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS, ...MARKETPLACE_MONEY_SYNTAX],
        },
    },

    // -------------------------------------------------------------------------
    // Fleet writes money through ONE call site. Among Fleet's server files (the handlers, lib/db/fleet*.ts, the fleet clock
    // and the pure lib/fleet/**) only lib/db/fleetMoney.ts may import the ledger spine, so a repair's charge is the one Fleet
    // line: a pending withdrawal, once, after the every-status read. Nor settlement, nor the desk's module, nor the desk's
    // writers as lib/db barrel members (`db.x`; a named import from the barrel is not caught, as on the operation side), nor a
    // dynamic import() of a money module, nor a direct write to a treasury table. Beside the operation and Marketplace bans
    // above, unchanged. No other block configures no-restricted-imports or no-restricted-properties for these files; the
    // syntax half carries the data layer's list where that applies (rule options do not merge across blocks). Proven against
    // the real config by tests/fleetMoneyBan.test.ts.
    // -------------------------------------------------------------------------
    {
        name: 'v16/fleet-money-has-one-call-site',
        files: ['api/actions/fleet.ts', 'lib/db/fleet*.ts', 'lib/db/sweeps/fleet.ts', 'lib/fleet/**/*.ts'],
        ignores: ['lib/db/fleetMoney.ts'],
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [
                    { regex: '(^|/)(ledgerSpine|settlement|finances)(\\.[jt]s)?$', message: FLEET_MONEY_MESSAGE },
                ],
            }],
            'no-restricted-properties': ['error',
                ...[...TREASURY_DESK_WRITERS, ...MEMBER_MONEY_WRITERS].map((property) => ({ property, message: FLEET_MONEY_MESSAGE })),
            ],
        },
    },
    {
        name: 'v16/fleet-money-has-one-call-site (syntax, the data layer)',
        files: ['api/actions/fleet.ts', 'lib/db/fleet*.ts', 'lib/db/sweeps/fleet.ts'],
        ignores: ['lib/db/fleetMoney.ts'],
        rules: { 'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS, ...FLEET_MONEY_SYNTAX] },
    },
    {
        name: 'v16/fleet-money-has-one-call-site (syntax, lib/fleet)',
        files: ['lib/fleet/**/*.ts'],
        rules: { 'no-restricted-syntax': ['error', ...FLEET_MONEY_SYNTAX] },
    },

    // -------------------------------------------------------------------------
    // Requests write money through ONE call site. Among the request side's server files (the handlers and
    // lib/db/request*.ts) only lib/db/requestFee.ts may import the ledger spine, so a completed job's fee is the one request
    // line: a receivable, once, on the account Accounts & rules names. Nor settlement, nor the desk's module, nor the desk's
    // or a member's writers as lib/db barrel members, nor a dynamic import() of a money module, nor a direct treasury write
    // or finance function. No other block configures no-restricted-imports or no-restricted-properties for these files; the
    // syntax half carries the data layer's list (rule options do not merge across blocks). Proven against the real config by
    // tests/requestFeeBan.test.ts.
    // -------------------------------------------------------------------------
    {
        name: 'v16/requests-money-has-one-call-site',
        files: ['api/actions/requests.ts', 'lib/db/request*.ts'],
        ignores: ['lib/db/requestFee.ts'],
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [
                    { regex: '(^|/)(ledgerSpine|settlement|finances)(\\.[jt]s)?$', message: REQUEST_MONEY_MESSAGE },
                ],
            }],
            'no-restricted-properties': ['error',
                ...[...TREASURY_DESK_WRITERS, ...MEMBER_MONEY_WRITERS].map((property) => ({ property, message: REQUEST_MONEY_MESSAGE })),
            ],
            'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS, ...REQUEST_MONEY_SYNTAX],
        },
    },

    // -------------------------------------------------------------------------
    // A search writes nothing, money least of all. The search's server files (lib/db/search/**, its kinds included) may
    // not import a money writer: the spine (postLedgerEntry), settlement or the treasury desk's module, and from the
    // lib/db barrel not the desk's writers by name. The ledger kind reads through lib/db/financePosition.ts, which stays
    // importable. No other block configures no-restricted-imports for these files (rule options do not merge across
    // blocks). Proven against the real config by tests/searchMoneyBan.test.ts. The week writes nothing either:
    // lib/db/week/** is under the same ban, the same test proving it.
    // -------------------------------------------------------------------------
    {
        name: 'v16/search-never-writes-money',
        files: ['lib/db/search/**/*.ts', 'lib/db/week/**/*.ts'],
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [
                    { regex: '(^|/)(ledgerSpine|settlement|finances)(\\.[jt]s)?$', message: SEARCH_MONEY_MESSAGE },
                    { regex: '(^|/)db(\\.[jt]s)?$', importNames: TREASURY_DESK_WRITERS, message: SEARCH_MONEY_MESSAGE },
                ],
            }],
            // No-restricted-imports cannot see a dynamic import(), so lib/db/search makes none; every import is static
            // and the bans above see it. The data layer's own list rides along (options do not merge).
            'no-restricted-syntax': ['error', ...DATA_LAYER_SYNTAX_BANS, {
                selector: 'ImportExpression',
                message: `${SEARCH_MONEY_MESSAGE} A dynamic import() is not seen by that ban: import statically.`,
            }],
        },
    },

    // -------------------------------------------------------------------------
    // Client must NEVER reference VITE_ADMIN_UID. Vite inlines VITE_-prefixed env
    // vars into the browser bundle, so a single `import.meta.env.VITE_ADMIN_UID`
    // in client code would ship the platform super-admin's UID (the sole
    // super-admin credential) to every visitor. The admin identity is server-only
    // (process.env.ADMIN_UID); the client learns admin status via the
    // platform:whoami RPC (a boolean), never the raw UID.
    // -------------------------------------------------------------------------
    {
        files: [
            'components/**/*.{ts,tsx}',
            'contexts/**/*.{ts,tsx}',
            'hooks/**/*.{ts,tsx}',
            'services/**/*.{ts,tsx}',
            '*.tsx',
        ],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector: "MemberExpression[property.name='VITE_ADMIN_UID']",
                    message: "Do not reference VITE_ADMIN_UID in client code — VITE_-prefixed env vars are inlined into the browser bundle, leaking the platform super-admin UID. Admin status comes from the platform:whoami RPC (boolean); the UID stays server-side (process.env.ADMIN_UID).",
                },
            ],
        },
    },

    // -------------------------------------------------------------------------
    // v16 Foundation 00 — no colour literals on the surface-token layer.
    // Every colour resolves through styles/surfaces.css (`bg-panel`, `text-ink`,
    // `border-line`, the accent set, ok/warn/risk/alert/info); a palette class, a
    // hex/rgb() value or a white/black utility is reported. Path-scoped and
    // RATCHETED: COLOUR_LITERAL_GUARDED_PATHS lists what is clean today, and
    // COLOUR_LITERAL_LEDGER (top of file) the files inside those paths that are
    // not yet — each leaves the ledger the day it is migrated. A local rule, not
    // another `no-restricted-syntax` entry: rule options do not merge across
    // blocks, so a second no-restricted-syntax block over components/** would
    // silently replace the VITE_ADMIN_UID guard above for every file it matched.
    // -------------------------------------------------------------------------
    {
        name: 'v16/colour-literals',
        files: COLOUR_LITERAL_GUARDED_PATHS,
        ignores: COLOUR_LITERAL_LEDGER,
        plugins: { myrsi: myrsiPlugin },
        rules: {
            'myrsi/no-colour-literals': 'error',
        },
    },

    // -------------------------------------------------------------------------
    // A kit Modal says its own failure. An error toast raised by a dialog (a component whose root is the <Modal>, or a
    // handler the Modal or something inside it runs) sits under the open dialog's backdrop, unread: the failure goes in the
    // Modal's `refusal` (or a field's error). tests/dialogErrorToastRule.test.ts.
    // -------------------------------------------------------------------------
    {
        name: 'v16/dialog-refusal',
        files: ['components/**/*.tsx'],
        plugins: { myrsi: myrsiPlugin },
        rules: {
            'myrsi/no-error-toast-in-dialog': 'error',
        },
    },

    // -------------------------------------------------------------------------
    // No new importer of a legacy part (LEGACY_PARTS, top of file). One block guards the client tree; each ledger file gets a
    // block of its own, later, that keeps only its own parts (rule options do not merge across blocks, so the later block is
    // the file's whole rule). No other block configures no-restricted-imports for these paths.
    // -------------------------------------------------------------------------
    {
        name: 'v16/legacy-parts',
        files: LEGACY_IMPORT_GUARDED_PATHS,
        rules: { 'no-restricted-imports': ['error', legacyImportBans()] },
    },
    ...Object.entries(LEGACY_IMPORT_LEDGER).map(([file, keep]) => ({
        name: `v16/legacy-parts/ledger/${file}`,
        files: [file],
        rules: { 'no-restricted-imports': ['error', legacyImportBans(keep)] },
    })),
];
