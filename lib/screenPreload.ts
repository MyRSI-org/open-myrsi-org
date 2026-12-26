/**
 * Starting a screen's code before it is opened (lib/preloadable.tsx): the ONE door the sidebar, Jump to, the console's nav and
 * the controls that open a dialog call. DashboardApp says which preloadable each view key and dialog is (its VIEW_CODE, beside
 * the switch), the admin console says which each of its pages is; a key with none does nothing. Only code moves, never data:
 * every caller is drawn only for a viewer who may open what it names, and the screen's own gates are untouched.
 */
export interface ScreenCode {
    preload: () => Promise<void>;
    isLoaded: () => boolean;
}

/** The dialogs whose code loads on its own and which a control can name. */
export type DialogKey = 'triage' | 'dispatch' | 'eam' | 'award-cert' | 'award-commend' | 'conduct' | 'create-job' | 'interview' | 'ad-hoc' | 'rate' | 'unit' | 'notice';

type CodeMap = Readonly<Record<string, ScreenCode>>;
let memberViews: CodeMap = {};
let clientViews: CodeMap = {};
let clientApp = false;
let dialogs: CodeMap = {};
let consolePages: CodeMap = {};

/** The member app's views by key, and the Client app's own on the keys it shares. */
export function registerViewCode(member: CodeMap, client: CodeMap): void { memberViews = member; clientViews = client; }
/** Which of the two apps this viewer is in (the shell says, from the server's fact). */
export function setClientApp(on: boolean): void { clientApp = on; }
export function registerDialogCode(codes: Readonly<Record<DialogKey, ScreenCode>>): void { dialogs = codes; }
export function registerConsoleCode(codes: CodeMap): void { consolePages = codes; }

const own = (codes: CodeMap, key: string): ScreenCode | null => (Object.hasOwn(codes, key) ? codes[key] : null);

/** A view key's code, for this viewer; null when it has none of its own. */
export const viewCodeOf = (view: string): ScreenCode | null => (clientApp ? own(clientViews, view) : null) ?? own(memberViews, view);

export function preloadView(view: string): void {
    // The console is a frame around its pages: opening it opens its Home.
    if (view === 'admin') preloadConsolePage('home');
    else void viewCodeOf(view)?.preload();
}
/**
 * A boot address's own page, started while the boot read is still out (lib/bootAddress.ts). The one start made before the viewer is
 * known, so it names only the page they followed a link to, and never a key the Client app draws a screen of its own on: that
 * one waits for the tier (AddressableRecords starts it behind the gate).
 */
export function preloadBootCode(view: string, page?: string): void {
    if (Object.hasOwn(clientViews, view)) return;
    if (view === 'admin') preloadConsolePage(page ?? 'home');
    else preloadView(view);
}
export function preloadDialog(key: DialogKey): void { void own(dialogs, key)?.preload(); }
/** A console page: the console's own code first (Jump to opens a page from anywhere), then the page's. */
export function preloadConsolePage(page: string): void {
    void Promise.resolve(viewCodeOf('admin')?.preload()).then(() => own(consolePages, page)?.preload());
}

/** How long a pointer rests on a control before its screen's code is started. */
export const HOVER_MS = 60;
// One pointer, so one timer: the control it rests on now (a re-render of that control must not lose it).
let hover: ReturnType<typeof setTimeout> | undefined;
const stopHover = () => { if (hover !== undefined) { clearTimeout(hover); hover = undefined; } };

export interface IntentProps {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onPointerDown: () => void;
    onFocus: () => void;
}

/** The handlers that start a screen's code when its control is about to be used: a rest of the pointer, the focus, a press. */
export function onIntent(start: () => void): IntentProps {
    const now = () => { stopHover(); start(); };
    return {
        onPointerEnter: () => { stopHover(); hover = setTimeout(() => { hover = undefined; start(); }, HOVER_MS); },
        onPointerLeave: stopHover,
        onPointerDown: now,
        onFocus: now,
    };
}

export const viewIntent = (view: string): IntentProps => onIntent(() => preloadView(view));
export const dialogIntent = (key: DialogKey): IntentProps => onIntent(() => preloadDialog(key));
export const consoleIntent = (page: string): IntentProps => onIntent(() => preloadConsolePage(page));

/** How many views the idle pass starts. */
export const IDLE_VIEWS = 4;
/** What the boot's own reads and Home's are given before the idle pass begins. */
export const IDLE_AFTER_MS = 2500;

/** A connection the idle pass never spends: the member asked to save data, or it is 2g or 3g. Unknown is allowed. */
export function idlePreloadAllowed(): boolean {
    const c = typeof navigator === 'undefined' ? undefined : (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (!c) return true;
    return c.saveData !== true && !['slow-2g', '2g', '3g'].includes(c.effectiveType ?? '');
}

/** Once, in the next idle moment (4 s at most). Returns its stop. */
export const whenIdle = (run: () => void): (() => void) => {
    if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(run, { timeout: 4000 });
        return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(run, 200);
    return () => clearTimeout(id);
};

/** Code of the shell's own, in an idle moment once the boot has settled, never on a connection to spare. Returns its stop. */
export function preloadWhenIdle(start: () => void): () => void {
    if (!idlePreloadAllowed()) return () => undefined;
    let cancel: () => void = () => undefined;
    const timer = setTimeout(() => { cancel = whenIdle(start); }, IDLE_AFTER_MS);
    return () => { clearTimeout(timer); cancel(); };
}

/**
 * The idle pass: once the boot has settled, the code of at most four of `views` (the viewer's own nav, in its order), one at a
 * time, each in an idle moment and after the page on screen has its own. Returns its stop.
 */
export function startIdlePreload(views: readonly string[], onScreen: string): () => void {
    if (!idlePreloadAllowed()) return () => undefined;
    let stopped = false;
    let cancel: () => void = () => undefined;
    const next = (left: readonly ScreenCode[]) => {
        if (stopped || left.length === 0) return;
        cancel = whenIdle(() => { void left[0].preload().then(() => next(left.slice(1))); });
    };
    const timer = setTimeout(() => {
        void Promise.resolve(viewCodeOf(onScreen)?.preload()).then(() => {
            const wanted = views.filter((v) => v !== onScreen).map(viewCodeOf).filter((c): c is ScreenCode => c !== null && !c.isLoaded());
            next([...new Set(wanted)].slice(0, IDLE_VIEWS));
        });
    }, IDLE_AFTER_MS);
    return () => { stopped = true; clearTimeout(timer); cancel(); };
}
