// What the server found in its database, and what it does about it. One look at start and one every 30 seconds until the site is
// open; then none. Nothing is written before the database is on v16, but by the database file itself, which an admin starts from the
// page.
import { log as baseLog } from '../log.js';
import { answerSetupWith, holdClosed, openNow, whenOpen } from '../start.js';
import { newInstallProblems } from '../envGuard.js';
import { rememberSavedLiveKit } from '../liveKitAddress.js';
import { publicSalt } from '../publicId.js';
import { newSetupCode, printSetupCode, runFirstBoot } from '../firstBoot.js';
import { newTablesAnswer, readDatabase, type Reading } from './probe.js';
import { doorAnswers, runFile, runIsGoing, sendFile, type RunAnswer } from './databaseDoor.js';
import type { SetupKind } from './files.js';
import { isAgreement, recordAgreement, type Agreement } from './licence.js';
import { runFirstStart, type FirstStartProgress } from './firstStart.js';
import { discordKeys } from './who.js';
import { answerSetup } from './door.js';
import { startSafetyCopySweep } from './safetyCopy.js';
import { startImportLook } from '../orgImport/run.js';
import { warnIfOpenToVisitors } from '../openToVisitors.js';
import { fetchEmptyLists } from '../catalogueLists.js';

const log = baseLog.child({ module: 'setup' });

export type SetupPhase = 'starting' | 'unreadable' | 'empty' | 'upgrade' | 'finishing' | 'ready';
export interface SetupJob { act: 'check' | 'run'; part: 'sending' | 'running' | 'asking' }

interface Setup {
    phase: SetupPhase;
    /** `install` or `upgrade`, once known. It stays known while the site finishes. */
    kind: SetupKind | null;
    /** setup.sql has been run: the page is the wizard. */
    door: boolean;
    /** Discord sign-in has keys to work with. */
    discord: boolean;
    job: SetupJob | null;
    /** The rehearsal of this kind succeeded. */
    checked: SetupKind | null;
    refusal: { act: SetupJob['act']; words: string } | null;
    progress: FirstStartProgress | null;
    /** What stopped the finishing work, in words. It is tried again by itself. */
    stuck: string | null;
    agreed: boolean;
    /** Everything else is done, and nobody has agreed to the licence yet: the page asks for it. */
    asksLicence: boolean;
    /** Settings a new install must change first: nothing is written while there is one. */
    weakKeys: string[];
    notes: string[];
}
const fresh = (): Setup => ({ phase: 'starting', kind: null, door: false, discord: false, job: null, checked: null, refusal: null, progress: null, stuck: null, agreed: false, asksLicence: false, weakKeys: [], notes: [] });

export const setup: Setup = fresh();
let code: string | null = null;
/** Agreed to in the wizard, with no table to write it in yet. */
let agreement: Agreement | null = null;
/** When the database file last ran for real: the REST layer may still show the old tables for a moment. */
let ranAt = 0;
let timer: NodeJS.Timeout | null = null;
let looking: Promise<void> | null = null;
let askedMeanwhile = false;

const AGAIN_MS = 30_000;
const SOON_MS = 2_000;
/** A server and its database are often started together: a few quick looks first. */
let quickLooks = 0;

// ── The console code ───────────────────────────────────────────────────────────────────────────────────────────────────

const INSTALL_SAYS = 'YOUR ONE-TIME SETUP CODE. Open your MyRSI site and enter it there:';
const UPGRADE_SAYS = 'ONLY IF YOU CANNOT SIGN IN WITH DISCORD: a one-time code for the setup page of your MyRSI site:';

/** Made only where the page has a use for it. */
function offerCode(): void {
    if (code !== null) return;
    code = newSetupCode();
    printSetupCode(code, setup.kind === 'install' ? INSTALL_SAYS : UPGRADE_SAYS);
}
export const setupCode = (): string | null => code;
/** On a new install the same code makes the admin afterwards, so it stays. On an upgrade it has done its work, and the next is new. */
export function codeWasUsed(): void {
    if (setup.kind === 'install') return;
    code = null;
    offerCode();
}

// ── Looking ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function lookIn(ms: number): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void look(); }, ms);
}

/** One look, and what follows from it. One asked for while another is going follows it. */
export function look(): Promise<void> {
    if (looking) { askedMeanwhile = true; return looking; }
    looking = (async () => {
        let next: number | null = AGAIN_MS;
        try {
            next = await act();
        } catch (e) {
            log.error('the setup met something it did not expect and will look again', { err: e });
            if (setup.phase === 'finishing') setup.stuck = 'The last setup step failed.';
        } finally {
            looking = null;
            if (next !== null) lookIn(askedMeanwhile ? 0 : next);
            askedMeanwhile = false;
        }
    })();
    return looking;
}

/** Answers when to look again; null once the site is open. */
async function act(): Promise<number | null> {
    if (setup.phase === 'ready') return null;
    // A run answers for itself.
    if (setup.job !== null) return SOON_MS;
    const read = await readDatabase();
    if (read.found === 'v16') return finish(read);
    if (Date.now() - ranAt < 600_000) { setup.phase = 'finishing'; return SOON_MS; }
    if (read.found === 'unreadable') return unreadable();
    const there = await doorAnswers();
    if (there === null) return unreadable();
    const kind: SetupKind = read.found === 'empty' ? 'install' : 'upgrade';
    if (setup.kind !== kind) { setup.checked = null; setup.refusal = null; }
    if (setup.phase !== read.found || setup.door !== there) log.warn(there ? 'the database is waiting for its setup: open the site to go on' : 'the database is not set up yet: open the site, it says what to do', { database: read.found });
    setup.kind = kind;
    setup.phase = read.found;
    setup.door = there;
    if (!there) setup.checked = null;
    setup.discord = (await discordKeys()) !== null;
    if (kind === 'install' && holdForKeys()) return AGAIN_MS;
    setup.weakKeys = [];
    if (there) offerCode();
    return AGAIN_MS;
}

/**
 * A new install starts with keys nobody can guess: whoever guessed the session key would be its admin. An organisation that is already
 * there is never held for it, only warned (lib/envGuard.ts). The settings of a running server do not change, so this ends with a restart.
 */
function holdForKeys(): boolean {
    const weak = newInstallProblems();
    if (weak.length > 0 && setup.weakKeys.length === 0) log.error('the setup is held: a key in the settings of this server is too easy to guess. Each needs at least 32 characters, 8 of them different. Make one with `openssl rand -hex 32`, or 64 random letters and digits from a password manager, a different one for each setting. Then restart the server.', { settings: weak });
    setup.weakKeys = weak;
    return weak.length > 0;
}

function unreadable(): number {
    if (setup.phase !== 'unreadable') log.error('the database cannot be read. Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and that the Supabase project is running and not paused. It is tried again by itself.');
    setup.phase = 'unreadable';
    quickLooks += 1;
    return quickLooks <= 4 ? 1_000 * quickLooks : AGAIN_MS;
}

/** The database is on v16. What it still needs from the app, then the doors open. */
async function finish(read: Reading): Promise<number | null> {
    setup.phase = 'finishing';
    setup.door = false;
    setup.kind = read.cameFrom === null ? 'install' : 'upgrade';
    setup.notes = read.notes;
    // schema.sql pasted by hand: the site has never been open.
    if (read.cameFrom === null && read.firstStart === null && holdForKeys()) return AGAIN_MS;
    setup.weakKeys = [];
    if (!await newTablesAnswer()) return SOON_MS;

    setup.agreed = isAgreement(read.licence);
    if (setup.agreed) setup.asksLicence = false;
    if (!setup.agreed && agreement !== null) {
        await recordAgreement(agreement);
        setup.agreed = true;
        log.info('the agreement to the licence is written down', { by: agreement.by, userId: agreement.userId });
    }

    const work = await runFirstStart(read.cameFrom, (p) => { setup.progress = p; });
    if (!work.open) {
        setup.stuck = work.failed === null ? null : `Step failed: ${work.failed}.`;
        return work.busy ? 5_000 : AGAIN_MS;
    }
    setup.stuck = null;
    // The first-start work may have added to what the upgrade said.
    if (setup.kind === 'upgrade') {
        const now = await readDatabase();
        if (now.found === 'v16') setup.notes = now.notes;
    }

    if (!setup.agreed) {
        // The file was pasted by hand, or the server stopped between the run and here.
        setup.discord = (await discordKeys()) !== null;
        offerCode();
        setup.asksLicence = true;
        return AGAIN_MS;
    }
    await runFirstBoot(setup.kind === 'install' ? code : null);

    setup.phase = 'ready';
    code = null;
    log.info('the database is ready; the site is open');
    openNow();
    if (work.later) tryTheRestLater(read.cameFrom, 1);
    return null;
}

/** Steps the site opened without: again after 30 s, then ever more slowly, and once more at every start. */
function tryTheRestLater(cameFrom: string | null, go: number): void {
    setTimeout(() => {
        void runFirstStart(cameFrom, () => undefined).then(
            (w) => { if ((!w.open || w.later) && go < 10) tryTheRestLater(cameFrom, go + 1); },
            (e: unknown) => { log.warn('the rest of the first-start work will be tried again', { err: e }); if (go < 10) tryTheRestLater(cameFrom, go + 1); });
    }, Math.min(AGAIN_MS * 2 ** (go - 1), 3_600_000)).unref();
}

/** What the site opened without, tried now: a list it waited for has just come. */
export async function finishTheRest(): Promise<void> {
    const read = await readDatabase();
    if (read.found === 'v16') await runFirstStart(read.cameFrom, () => undefined);
}

// ── What the page asks for ─────────────────────────────────────────────────────────────────────────────────────────────

const SILENT = 'The database stopped responding. Nothing was changed. Try again.';
const pause = (ms: number) => new Promise((r) => { setTimeout(r, ms); });

/** The file, sent again where the database does not have the whole of it, and run. A lost answer waits until the run has ended. */
async function drive(act_: SetupJob['act'], kind: SetupKind): Promise<RunAnswer> {
    for (let go = 1; ; go += 1) {
        setup.job = { act: act_, part: 'sending' };
        let sent = await sendFile(kind);
        if (!sent.ok && sent.why === 'lost') { await pause(1_000); sent = await sendFile(kind); }
        if (!sent.ok) return sent;
        setup.job = { act: act_, part: 'running' };
        const ran = await runFile(kind, act_ === 'check');
        if (ran.ok || ran.why === 'lost' || !/did not arrive whole/.test(ran.words) || go === 2) return ran;
    }
}

async function untilItEnded(kind: SetupKind): Promise<void> {
    setup.job = { act: setup.job?.act ?? 'run', part: 'asking' };
    // The database stops a run after five minutes.
    for (const until = Date.now() + 400_000; Date.now() < until; await pause(3_000)) if (await runIsGoing(kind) === false) return;
}

/** Runs the file on the real data and puts everything back. */
export async function check(kind: SetupKind): Promise<void> {
    if (setup.job !== null) return;
    setup.refusal = null;
    setup.checked = null;
    try {
        const ran = await drive('check', kind);
        if (ran.ok) { setup.checked = kind; log.info('the check of the database went well; nothing was changed', { kind }); return; }
        if (ran.why === 'lost') await untilItEnded(kind);
        setup.refusal = { act: 'check', words: ran.why === 'refused' ? ran.words : SILENT };
        log.warn('the check of the database did not go through; nothing was changed', { kind, words: setup.refusal.words });
    } finally {
        setup.job = null;
    }
}

/** The real run. `who` is written down as soon as there is a place for it. */
export async function run(kind: SetupKind, who: Agreement): Promise<void> {
    if (setup.job !== null) return;
    setup.refusal = null;
    agreement = who;
    try {
        log.info('the database file is running', { kind });
        const ran = await drive('run', kind);
        if (!ran.ok && ran.why === 'lost') await untilItEnded(kind);
        // Whatever was answered, the stamp says whether it is done: it is written by the file itself, in the same all-or-nothing run.
        if (ran.ok || (await readDatabase()).found === 'v16') {
            ranAt = Date.now();
            setup.phase = 'finishing';
            log.info('the database is on v16', { kind });
            return;
        }
        // Done by nobody yet, or the REST layer is a moment behind: asked once more before saying no.
        await pause(3_000);
        if ((await readDatabase()).found === 'v16') { ranAt = Date.now(); setup.phase = 'finishing'; return; }
        setup.checked = null;
        setup.refusal = { act: 'run', words: ran.why === 'refused' ? ran.words : SILENT };
        log.error('the database file did not go through; nothing was changed', { kind, words: setup.refusal.words });
    } finally {
        setup.job = null;
        lookIn(0);
    }
}

/** An agreement given while the site waits for nothing else. */
export async function agreeNow(who: Agreement): Promise<void> {
    await recordAgreement(who);
    setup.agreed = true;
    setup.asksLicence = false;
    log.info('the agreement to the licence is written down', { by: who.by, userId: who.userId });
    lookIn(0);
}

/** Closes the site and starts looking. Called once, before the server listens. */
export function startUp(): void {
    holdClosed();
    publicSalt();
    answerSetupWith(answerSetup);
    whenOpen(startSafetyCopySweep);
    whenOpen(startImportLook);
    whenOpen(rememberSavedLiveKit);
    whenOpen(() => { void warnIfOpenToVisitors(); });
    whenOpen(() => { void fetchEmptyLists(finishTheRest).catch((e: unknown) => log.warn('the lists of the game were not looked at', { err: e })); });
    lookIn(0);
}

/** For tests: as a new process. */
export function _resetSetup(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    looking = null;
    askedMeanwhile = false;
    code = null;
    agreement = null;
    ranAt = 0;
    quickLooks = 0;
    Object.assign(setup, fresh());
}
