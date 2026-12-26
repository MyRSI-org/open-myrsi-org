import { defineConfig, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { availableParallelism } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { configDefaults, type TestProjectConfiguration } from 'vitest/config';
import { TIME_BUDGET_SCALE_ENV, budgetScaleFor } from './tests/helpers/timeBudget';

// The member shell's state layer, packed as ONE chunk. Before the chips stopped importing hooks/useJumpTo,
// contexts/useNavActions and lib/viewGates, the chips dragged these modules along, so the build packed them with the chips in
// a single chunk that every face holding a chip shared. Once the landing's chips no longer reach them, the automatic split
// cuts them by importer set into a dozen small chunks, and a member's home preloads eleven more files (+6.2 KB gz). This
// group keeps them together as before, and only them (no dependency is captured with them).
export const SHELL_STATE_CHUNK: readonly string[] = [
  'components/views/personnel/duty/coverModel.ts', 'components/views/tools/commsNetsModel.ts',
  'contexts/ActivityContext.tsx', 'contexts/AnnouncementsContext.tsx', 'contexts/AuthContext.tsx', 'contexts/DataContext.tsx',
  'contexts/FinancesContext.tsx', 'contexts/FleetContext.tsx', 'contexts/GovernmentContext.tsx', 'contexts/HRContext.tsx',
  'contexts/IntelContext.tsx', 'contexts/MarketplaceLiveWorkContext.tsx', 'contexts/MembersContext.tsx',
  'contexts/ModalRegistryContext.tsx', 'contexts/OperationsContext.tsx', 'contexts/PushNotificationContext.tsx',
  'contexts/QuartermasterContext.tsx', 'contexts/RequestsContext.tsx', 'contexts/SessionContext.tsx', 'contexts/UIContext.tsx',
  'contexts/WarehouseContext.tsx', 'contexts/dataFieldContext.ts', 'contexts/modalActionsContext.ts', 'contexts/useDataField.ts',
  'contexts/useIsFetching.ts', 'contexts/useModalActions.ts', 'contexts/useNavActions.ts', 'contexts/useShellFlags.ts',
  'contexts/useWatchSubset.ts',
  'hooks/useJumpTo.ts',
  'lib/clientTier.ts', 'lib/commsBot/shapes.ts', 'lib/commsNets.ts', 'lib/commsVoice.ts', 'lib/deleteSelfCheck.ts', 'lib/directory.ts',
  'lib/discordSignInWords.ts', 'lib/eamTone.ts', 'lib/genGuard.ts', 'lib/governmentSwitch.ts', 'lib/handleChangeDismiss.ts',
  'lib/hrPerms.ts', 'lib/intelLegacyFeed.ts', 'lib/marketplaceLiveWork.ts', 'lib/moduleNav.ts', 'lib/oauthCsrf.ts', 'lib/occupancy.ts',
  'lib/operations/listWindow.ts', 'lib/operations/openPage.ts', 'lib/operations/splitBasis.ts', 'lib/pendingIdentity.ts',
  'lib/peopleOps.ts', 'lib/publicPageRead.ts', 'lib/pushDevice.ts', 'lib/requestToastReads.ts', 'lib/rowReads.ts', 'lib/stampMap.ts',
  'lib/textSanitize.ts', 'lib/viewGates.ts',
  'utils/pushUtils.ts',
];
const SHELL_STATE_IDS = new Set(SHELL_STATE_CHUNK.map((m) => `${import.meta.dirname.replace(/\\/g, '/')}/${m}`));

// The screen test files that run on forks, each with a jsdom of its own, never in the shared vmThreads worker: under
// vmThreads the jsdom window IS the global, so its `location` cannot be redefined, and it has no Node web streams, which
// undici (lib/supabaseServer.ts) needs at import. A screen test that does either fails loudly there and is added here.
// It also lacks performance.mark / measure / getEntriesByName, and objects Node's own functions make are of another realm
// (structuredClone([1]) instanceof Array, new URL('x')'s error instanceof TypeError: both false). Those fail QUIETLY, by
// taking the other branch: a screen test reaching code that branches on one goes on this list too.
const SCREEN_TESTS_ON_FORKS = [
  // they redefine window.location
  'tests/platformDownScreen.test.tsx',
  'tests/platformOutageScreen.test.tsx',
  'tests/sidebarShell.test.tsx',
  'tests/smoke.test.tsx',
  // they load lib/supabaseServer.ts
  'tests/adminRadioTab.test.tsx',
  'tests/caseFileUi.test.tsx',
  'tests/commendationCitationForms.test.tsx',
  'tests/commsBoardDiscord.test.tsx',
  'tests/consoleConnections.test.tsx',
  'tests/consoleIdentityTheme.test.tsx',
  'tests/coverGrid.test.tsx',
  'tests/dutyGapRow.test.tsx',
  'tests/issueKitMany.test.tsx',
  'tests/issueKitOperation.test.tsx',
  'tests/logisticsS4.test.tsx',
  'tests/officeGrantEditorRebase.test.tsx',
  'tests/publicDoorOpenings.test.tsx',
  'tests/wikiDeleteDialog.test.tsx',
];

// The screen tests on vmThreads take html-react-parser's own browser bundle. Its CommonJS entry require()s domhandler 6,
// which is ESM only, and Vitest's vm loader can require() an ES module only from Node 24.9 on. On an older Node every file
// reaching the parser failed at import ("Cannot use import statement outside a module").
// Same package, same version, on every Node; it reads through DOMParser, as the build we ship does. `server.deps.inline`
// does not help: an inlined CommonJS file still require()s through that loader.
const VM_SCREEN_ALIAS = [
  { find: /^html-react-parser$/, replacement: `${import.meta.dirname}/node_modules/html-react-parser/dist/html-react-parser.js` },
];

// A server test file (.test.ts) runs in node and a screen test file (.test.tsx) in jsdom: a jsdom costs about a second a
// file to build, and the server files never touch it. A .test.ts that needs the DOM names jsdom as its environment on its
// first line, as tests/testEnvironmentDocblock.test.ts does. The screen files share a jsdom build per worker (vmThreads:
// each file still gets a fresh window and module graph), but for the list above. Every project takes the whole `test`
// block below (`extends: true`): setup, globals, workers, timeouts, env.
const TEST_PROJECTS: TestProjectConfiguration[] = [
  { extends: true, test: { name: 'node', environment: 'node', include: ['**/*.{test,spec}.?(c|m)[jt]s'] } },
  {
    extends: true,
    test: {
      name: 'dom', environment: 'jsdom', pool: 'vmThreads',
      alias: VM_SCREEN_ALIAS,
      include: ['**/*.{test,spec}.?(c|m)[jt]sx'], exclude: [...configDefaults.exclude, ...SCREEN_TESTS_ON_FORKS],
    },
  },
  { extends: true, test: { name: 'dom-forks', environment: 'jsdom', include: SCREEN_TESTS_ON_FORKS } },
];

// A vmThreads worker is recycled only between files, once its heap passes `vmMemoryLimit`. Left unset, that limit is
// the machine's memory over maxWorkers: about 4 GB on CI's 16 GB, 4-core runner. But a worker thread's heap ends where
// the process's does, about 2 GB there with no NODE_OPTIONS, and under coverage a screen worker's heap only grows. So
// the worker filled its heap long before it was due for recycling, died with exit code 1 in whichever file it had
// reached, and took the run with it. The limit is half of the heap a worker actually has, read in the process that
// spawns them, so a file always starts with room for itself, on any machine and whatever NODE_OPTIONS sets.
export const VM_WORKER_RECYCLE_BYTES = Math.floor(getHeapStatistics().heap_size_limit / 2);

// The return is typed so the `test` block is checked as one object (with `projects`, the overloads' inference lost it).
export default defineConfig((): UserConfig => {
  // Under coverage every time budget scales, these defaults here and each explicit one through timeBudget
  // (tests/helpers/timeBudget.ts), read from the command line this config was loaded for.
  const budgetScale = budgetScaleFor(process.argv);
  return {
    // Only `VITE_`-prefixed env vars are ever exposed to the client via
    // import.meta.env. This is Vite's default, set explicitly as a guard: the
    // previous empty-prefix env read loaded ALL env vars into an unused `const env`
    // — a footgun, since a future `define` wiring it in would silently bundle a
    // server secret. That dead read is removed.
    envPrefix: 'VITE_',
    server: {
      port: 3000,
      host: '0.0.0.0',
    },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': import.meta.dirname,
      }
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './tests/setup.ts',
      projects: TEST_PROJECTS,
      // At most six test workers: the default (one per core) took the whole machine while lanes ran. And never more than the
      // machine has: the 4-vCPU CI runner ran six workers on four.
      maxWorkers: Math.min(6, availableParallelism()),
      vmMemoryLimit: VM_WORKER_RECYCLE_BYTES,
      testTimeout: 5_000 * budgetScale,
      hookTimeout: 10_000 * budgetScale,
      env: { [TIME_BUDGET_SCALE_ENV]: String(budgetScale) },
      // Vitest 5 turned this on by default (call history cleared before every test).
      // Held at Vitest 4's value so the upgrade changes the runner, not what a test
      // asserts: the suite is green either way (18,052 passed under both).
      clearMocks: false,
      coverage: {
        // Regression floor, not an aspiration. Scope is the server /
        // business-logic surface (lib + api) where unit testing is most valuable
        // and where the planned auth/dispatcher/mapper tests will land; the
        // 96K-line untested UI is intentionally out of the denominator so the
        // gate isn't dominated by component churn. `include` counts untested
        // files too (Vitest 4 dropped `all: true`, which did it before), so the
        // baseline is honest (~6% lines today). Thresholds sit ~2 points under
        // the measured baseline: they pass now and catch a drop (e.g. mass test
        // deletion) without failing normal PRs. Ratchet these up as coverage
        // grows — do not let them drift down.
        //
        // RATCHETED. The floors below were set against a ~6% baseline and never
        // moved while the suite grew to 2,762 tests. Measured that day: statements
        // 36.87%, branches 32.09%, functions 33.81%, lines 38.79% — so the old
        // 5/5/3/3 left thirty points of slack, in which every test in the security
        // suite could have been deleted without the gate noticing. A floor that far
        // under the real number is not a floor.
        provider: 'v8',
        include: ['lib/**', 'api/**'],
        exclude: ['**/*.d.ts'],
        reporter: ['text-summary'],
        thresholds: {
          lines: 86,
          statements: 82,
          functions: 86,
          branches: 73,
        },
      },
    },
    build: {
      // dist/.vite/manifest.json: which chunk each source became and what it imports. api/index.ts names a host's own code in
      // the document from it (lib/bootPreload.ts). Never served: express.static skips a dot folder.
      manifest: true,
      // The font files are never inlined into the stylesheet: a small subset (JetBrains Mono's cyrillic-ext and vietnamese) under
      // the 4 kB default went in as base64, about 20 kB gz on the one render-blocking stylesheet of every document, for faces a
      // page draws only when it meets those letters. As files they load only then, and api/sw.ts keeps them (FONT_FILE). No font
      // file of any kind is inlined, so the CSP's font-src is 'self' alone.
      assetsInlineLimit: (file: string) => (/\.(?:woff2?|ttf|otf|eot)$/i.test(file) ? false : undefined),
      rolldownOptions: {
        // The kit's barrel is re-exports and nothing else, and nothing it names registers anything on import: whoever takes one
        // part of it gets that part, never all of it. Only this file; every package keeps what its own package.json says.
        treeshake: { moduleSideEffects: [{ test: /[\\/]components[\\/]shared[\\/]ui[\\/]index\.ts$/, sideEffects: false }] },
        output: {
          // Priority groups, not `manualChunks` (deprecated in rolldown, which converts it to
          // groups that capture a module's dependencies recursively in visit order). That
          // capture is how react-konva 19.3, which imports react-dom, pulled react-dom's shim
          // into vendor-canvas, and how react/jsx-runtime landed in vendor-editor: vendor-react
          // and the entry then imported both, so every landing visitor downloaded konva and
          // tiptap. Here the framework group claims react / react-dom / scheduler FIRST
          // (priority 40), so a heavy library's group can no longer capture them. Patterns
          // take either path separator (a Windows build saw `node_modules\react\`).
          codeSplitting: {
            groups: [
              // Framework core in its own small chunk: the entry preloads ONLY this, not the heavy libs below.
              { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 40 },
              { name: 'vendor-livekit', test: /node_modules[\\/].*livekit/, priority: 30 },
              // Heavy libraries used ONLY by lazy-loaded views: each its own chunk, pulled by those
              // lazy view chunks on demand, NOT merged into a catch-all `vendor` chunk that the entry
              // modulepreloads (which shipped konva/tiptap to every unauthenticated landing visitor).
              { name: 'vendor-canvas', test: /node_modules[\\/].*konva/, priority: 30 },                  // operations/board/TacticalBoard (lazy)
              { name: 'vendor-editor', test: /node_modules[\\/].*(@tiptap|prosemirror)/, priority: 30 },   // Wiki/Government editors (lazy)
              { name: 'vendor-capture', test: /node_modules[\\/]modern-screenshot[\\/]/, priority: 30 }, // The report's picture (lib/capture/drawFrame.ts, lazy)
              { name: 'vendor', test: /node_modules[\\/]/, priority: 10 },
              // The shell's state layer, exactly the files named above: see SHELL_STATE_CHUNK.
              { name: 'shell-state', test: (id: string) => SHELL_STATE_IDS.has(id.replace(/\\/g, '/')), priority: 5, includeDependenciesRecursively: false },
            ],
          },
        }
      },
      chunkSizeWarningLimit: 1000
    }
  };
});
