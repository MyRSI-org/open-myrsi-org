// The import of an org's file, as the console drives it. The database does
// the import in one transaction (import.sql); here is what comes before and after it: the seal, the cleaners, the pictures, the closed
// site, the sign-out and the restart. Whether an org came in is never a guess: the mark `imported_org` is written by that transaction.
import { BadRequest } from '../../api/actions/badRequest.js';
import { mustBeAdmin } from '../adminRole.js';
import { securityAudit } from '../audit.js';
import { placedClientRoleId } from '../db/common.js';
import { readPlatformSettingsUncached, writeForceLogout, writePlatformSettingsTogether } from '../db/platform.js';
import { refusedDenial, type RenderableDenial } from '../errors.js';
import { HEADER_PART, PICTURES_PART, type SealRefusal } from '../exportSeal.js';
import { THE_ORG_ID } from '../installation.js';
import { log as baseLog } from '../log.js';
import { askRestart } from '../restart.js';
import { setupText } from '../setup/files.js';
import { supabase } from '../supabaseServer.js';
import { closeNow, openNowAgain } from '../upkeep.js';
import { cleanHeader, cleanRows } from './clean.js';
import { importCall, importedMark, type Answer } from './database.js';
import { importStep, setImportStep } from './going.js';
import { forgetPictures, keepPictures, PicturesFailed, PicturesFull, placePictures, takeBackPictures, waitingCount } from './pictures.js';
import { LIMITS, NEW_SERVER, TABLES } from './rulings.js';
import { knowsAKey, placeText, readPart, readPlace } from './seal.js';
import { PARTS_AT_ONCE, type ImportCheck, type ImportOrgFacts, type ImportState, type PartsTaken } from './state.js';
import { CLOSED_WORDS, countLines, lossLines, noteLines, oldWords, STAYS, usedWords, WORDS } from './words.js';

const log = baseLog.child({ module: 'orgImport' });
const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
/** An act that starts longer work answers within this, done or not: no proxy gives up on it. */
const ANSWER_MS = 20_000;

// ── What the page is told (state.ts) ──────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const counts = (v: unknown): Record<string, number> => Object.fromEntries(Object.entries(obj(v)).map(([k, n]) => [k, num(n)]));

function orgFacts(header: unknown): ImportOrgFacts {
    const h = obj(header), o = obj(h.sourceOrg);
    return { name: str(o.name), address: str(o.address), createdAt: str(o.createdAt) || null, exportedAt: str(h.exportedAt), members: typeof o.members === 'number' ? o.members : null };
}
/** `kept`: the pictures of the file that are waiting here. */
function checkFor(digest: unknown, summary: unknown, kept: number): ImportCheck {
    const s = obj(summary), you = obj(s.you), out = obj(s.left_there), others = obj(s.others);
    const left = counts(s.left);
    for (const [table, n] of Object.entries(counts(out.rows))) if (n > 0) left[`there:${table}`] = n;
    const lost = num(out.picturesRefused) + num(out.picturesMissing) + Math.max(0, num(s.pictures) - kept);
    if (lost > 0) left.picture = (left.picture ?? 0) + lost;
    return {
        digest: str(digest), days: num(s.days),
        notes: noteLines({ days: num(s.days), early: num(s.early), banned: you.banned === true, suspended: you.suspended === true, memberLoses: Array.isArray(s.member_loses) ? s.member_loses.length : 0, clientChanges: s.client_changes === true, settingsLeft: Array.isArray(s.settings_left) ? s.settings_left.length : 0, clearances: num(others.clearance), offices: num(others.office) }),
        you: { name: str(you.name) || null, confirm: you.in_file !== true || you.client === true || you.left === true || you.deleted === true },
        comes: countLines(counts(s.comes)), pictures: Math.min(kept, num(s.pictures)), left: lossLines(left), stays: STAYS,
        feeds: list(s.feeds).map((f) => ({ label: str(f.label), url: str(f.url) })),
        // Never the Discord ids: a tick is a member's number, and the server adds the rest.
        holders: list(s.holders).map((h) => ({ id: num(h.id), name: str(h.name), handle: str(h.handle) || null, role: str(h.role), clearance: str(h.clearance) || null, left: h.left === true, banned: h.banned === true, suspended: h.suspended === true })),
    };
}

// ── Refusals ──────────────────────────────────────────────────────────────────

const refuse = (words: string, code: string, userId: number, httpStatus = 409): RenderableDenial =>
    refusedDenial(words, { auditEvent: 'org_import.refused', httpStatus, clientCode: code, fields: { organizationId: THE_ORG_ID, userId, code } });
const GONE = { words: WORDS.gone, code: 'IMPORT_GONE' }, SILENT = { words: WORDS.silent, code: 'IMPORT_SILENT' };
type Refusal = { words: string; code: string };
const refusalIn = (a: Exclude<Answer, { is: 'done' }>): Refusal => (a.is === 'gone' ? GONE : a.is === 'lost' ? SILENT : { words: a.words, code: a.code });
function valueOf(a: Answer, userId: number): Record<string, unknown> {
    if (a.is === 'done') return a.value;
    const r = refusalIn(a);
    throw refuse(r.words, r.code, userId, a.is === 'lost' ? 503 : 409);
}
function notWhileBusy(userId: number): void {
    const step = importStep();
    if (step !== null) throw refuse(step === 'checking' ? WORDS.checking : WORDS.running, 'IMPORT_BUSY', userId);
}

/** The last thing that did not go through, until something new is begun. For everybody on the page, in this process. */
let failed: ImportState['failed'] = null;
const fail = (r: Refusal): void => { failed = { words: r.words, code: r.code, at: new Date().toISOString() }; };

// ── The six acts ──────────────────────────────────────────────────────────────

async function memberName(id: number): Promise<string | null> {
    const { data } = await supabase.from('users').select('name, display_name').eq('organization_id', THE_ORG_ID).eq('id', id).maybeSingle();
    return data ? str(data.display_name) || str(data.name) || null : null;
}
const ASK_AT_ONCE = 12;
/** The tables with a row in them that a new server leaves empty. Of those a file can hold, and whoever the row belongs to; the database asks for the rest. */
async function filled(): Promise<string[]> {
    const may = new Set(Object.values(NEW_SERVER).join(' ').split(' '));
    const ask = Object.entries(TABLES).filter(([table]) => !may.has(table) || table === 'quartermaster_catalog').map(([table, r]) => ({ table, column: r.cols.split(' ')[0] }));
    const out: string[] = [];
    for (let i = 0; i < ask.length; i += ASK_AT_ONCE) {
        const got = await Promise.all(ask.slice(i, i + ASK_AT_ONCE).map(async ({ table, column }) => {
            const rows = supabase.from(table).select(column).limit(1);
            // The server's own list of kit items belongs to nobody
            const { data } = await (table === 'quartermaster_catalog' ? rows.not('organization_id', 'is', null) : rows);
            return (data ?? []).length > 0 ? [table] : [];
        }));
        out.push(...got.flat());
    }
    return out.sort();
}
/** Enough to say no before anything is pasted. `closely`: every kind of record, for the page that is about to show the text. The database asks for itself, at the check and in the import. */
async function usedAlready(closely: boolean): Promise<string | null> {
    const client = await placedClientRoleId(THE_ORG_ID);
    if (client === null) return null;
    const members = await supabase.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', THE_ORG_ID).neq('role_id', client);
    const requests = await supabase.from('service_requests').select('id', { count: 'exact', head: true }).eq('organization_id', THE_ORG_ID);
    if (members.error || requests.error) return null;
    const m = members.count ?? 0, r = requests.count ?? 0;
    const kinds = closely ? await filled() : r > 0 ? ['service_requests'] : [];
    return m <= 1 && kinds.length === 0 ? null : usedWords(m, kinds);
}

/** The pictures of the file that came through their own check. The number in the file, where the store does not answer: the run asks it again. */
const keptOf = (exportId: string, all: number): Promise<number> => (all === 0 ? Promise.resolve(0) : waitingCount(exportId).catch(() => all));

export async function importState(userId: number, ask: { text?: unknown; wait?: unknown } = {}): Promise<ImportState> {
    await mustBeAdmin(userId, 'org_import.denied');
    return stateFor(userId, ask);
}
async function stateFor(userId: number, ask: { text?: unknown; wait?: unknown } = {}): Promise<ImportState> {
    const out: ImportState = { there: false, closesAt: null, ready: knowsAKey(), busy: importStep(), failed, imported: null, used: null, file: null, databaseBytes: null };
    // The database answers nobody else while it works, and the page needs no more than this.
    if (out.busy !== null) return { ...out, there: true };
    const mark = await importedMark();
    if (mark !== null) {
        const by = num(mark.by);
        out.imported = { name: str(mark.name), address: str(mark.address), exportedAt: str(mark.exportedAt), at: str(mark.at), by, byName: await memberName(by), counts: countLines(counts(mark.counts)), left: lossLines(counts(mark.left)) };
        return out;
    }
    out.used = await usedAlready(ask.text === true);
    if (ask.text === true && out.used === null) out.text = setupText('import.sql');
    const a = await importCall('state', {}, ask.wait === true);
    if (a.is === 'gone') return out;
    // Begun meanwhile, in this process or another: the page asks again.
    if (importStep() !== null) return { ...out, there: true, busy: importStep() };
    const s = valueOf(a, userId);
    out.there = true;
    out.closesAt = str(s.closes_at);
    out.databaseBytes = num(s.database_bytes);
    out.used ??= str(s.used) || null;
    if (s.export !== null) {
        const checked = s.checked_by === userId && s.digest !== null;
        out.file = {
            exportId: str(s.export), org: orgFacts(s.header), parts: num(s.next), whole: s.whole === true,
            // The digest is made for the one who checked: another admin checks for themselves.
            checked: checked ? checkFor(s.digest, s.summary, await keptOf(str(s.export), num(obj(s.summary).pictures))) : null,
        };
    }
    return out;
}

const SEAL_SAYS: Readonly<Record<SealRefusal | 'lines', Refusal>> = {
    unsealed: { words: WORDS.unsealed, code: 'IMPORT_UNSEALED' }, newer: { words: WORDS.newer, code: 'IMPORT_NEWER' }, order: { words: WORDS.parts, code: 'IMPORT_PARTS' },
    changed: { words: WORDS.file, code: 'IMPORT_FILE' }, cut_off: { words: WORDS.file, code: 'IMPORT_FILE' }, lines: { words: WORDS.file, code: 'IMPORT_FILE' },
};

/** Some parts of the file, in order. `after`: what the last answer gave, or null for the first part. Parts that are here already are answered again. */
export async function takeParts(userId: number, raw: { parts?: unknown; after?: unknown }): Promise<PartsTaken> {
    await mustBeAdmin(userId, 'org_import.denied');
    notWhileBusy(userId);
    if (!knowsAKey()) throw refuse(WORDS.noKey, 'IMPORT_NO_KEY', userId);
    const parts = Array.isArray(raw.parts) ? raw.parts.map(obj) : [];
    if (parts.length === 0 || parts.length > PARTS_AT_ONCE || parts.some((p) => typeof p.text !== 'string' || typeof p.seal !== 'string')) throw new BadRequest(WORDS.parts);
    let at = raw.after === null || raw.after === undefined ? null : readPlace(raw.after);
    if (at === null && raw.after !== null && raw.after !== undefined) throw refuse(WORDS.parts, 'IMPORT_PARTS', userId);
    failed = null;
    let org: ImportOrgFacts | null = null, next = 0;
    for (const p of parts) {
        const read = readPart(at, { text: str(p.text), seal: str(p.seal) });
        if (!read.ok) { const r = SEAL_SAYS[read.why]; throw refuse(r.words, r.code, userId); }
        const part = read.part;
        let rows = part.rows;
        if (part.table === HEADER_PART) {
            const header = cleanHeader(rows[0]);
            if (header === null) throw refuse(WORDS.file, 'IMPORT_FILE', userId);
            rows = [header];
            org = orgFacts(header);
            // Said before the rest is sent; the database asks again at the check
            const days = Math.floor((Date.now() - Date.parse(org.exportedAt)) / 86_400_000);
            if (days > LIMITS.days) throw refuse(oldWords(days), 'IMPORT_OLD', userId);
        } else if (part.table === PICTURES_PART) await keep(part.at.exportId, part.pictures, userId);
        else {
            const clean = cleanRows(part.table, rows);
            rows = clean.rows;
            if (clean.changed > 0) log.info('values of the file were cleaned', { table: part.table, n: clean.changed });
        }
        const args = { p_export: part.at.exportId, p_n: part.at.n, p_table: part.table, p_seal: part.seal, p_rows: rows };
        let a = await importCall('put', args);
        // A part that is there already is answered like a new one.
        if (a.is === 'lost') { await pause(500); a = await importCall('put', args); }
        next = num(valueOf(a, userId).next);
        at = part.at;
    }
    if (at === null) throw new BadRequest(WORDS.parts);
    return { after: placeText(at), parts: next, whole: at.ended, exportId: at.exportId, org };
}
async function keep(exportId: string, pictures: Parameters<typeof keepPictures>[1], userId: number): Promise<void> {
    try {
        const { damaged } = await keepPictures(exportId, pictures);
        if (damaged > 0) log.info('pictures of the file were left out', { n: damaged });
    } catch (e) {
        if (e instanceof PicturesFull) throw refuse(WORDS.pictureRoom, 'IMPORT_PICTURE_ROOM', userId);
        if (e instanceof PicturesFailed) throw refuse(WORDS.pictureStore, 'IMPORT_PICTURE_STORE', userId, 503);
        throw e;
    }
}

/** Reads the whole file against this server. The answer is the state: with `file.checked`, with `failed`, or still busy. */
export async function checkFile(userId: number): Promise<ImportState> {
    await mustBeAdmin(userId, 'org_import.denied');
    notWhileBusy(userId);
    setImportStep('checking');
    failed = null;
    const work = (async () => {
        try {
            let a = await importCall('check', { p_by: userId });
            // It may still be at it: whoever asks for the state after that is answered when it is over.
            for (const until = Date.now() + 330_000; a.is === 'lost' && Date.now() < until; ) {
                await pause(3_000);
                const s = await importCall('state');
                if (s.is === 'done') { a = s.value.digest !== null && s.value.checked_by === userId ? s : { is: 'refused', ...SILENT }; break; }
                if (s.is === 'gone') a = s;
            }
            if (a.is !== 'done') { const r = refusalIn(a); fail(r); securityAudit({ event: 'org_import.refused', outcome: 'denied', organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:import_check', code: r.code }); return; }
            const quiet = obj(obj(a.value.summary ?? a.value).quiet);
            if (Object.keys(quiet).length > 0) log.info('links of the file that lead nowhere were settled', { quiet });
        } catch (e) {
            log.error('the check of a file met something it did not expect', { err: e });
            fail({ words: WORDS.unexpected, code: 'IMPORT_UNEXPECTED' });
        } finally {
            setImportStep(null);
        }
    })();
    await Promise.race([work, pause(ANSWER_MS)]);
    return stateFor(userId);
}

const addressOf = (v: unknown): string => str(v).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** Starts the import. The state says how it goes; a 401 means it went through and this server is starting again. */
export async function runImport(userId: number, raw: { digest?: unknown; address?: unknown; ticks?: unknown; notMe?: unknown }): Promise<ImportState> {
    await mustBeAdmin(userId, 'org_import.denied');
    notWhileBusy(userId);
    // Taken before the first question to the database: a second press finds it taken.
    setImportStep('pictures');
    let started = false;
    try {
        const s = valueOf(await importCall('state'), userId);
        if (s.export === null || s.whole !== true) throw refuse(WORDS.noFile, 'IMPORT_NO_FILE', userId);
        if (s.digest === null || s.digest !== raw.digest || s.checked_by !== userId) throw refuse(WORDS.again, 'IMPORT_AGAIN', userId);
        const org = orgFacts(s.header), typed = addressOf(raw.address);
        if (typed === '' || (typed !== org.address && typed !== org.address.split('.')[0])) throw refuse(WORDS.address, 'IMPORT_ADDRESS', userId, 400);
        if (checkFor(s.digest, s.summary, 0).you.confirm && raw.notMe !== true) throw refuse(WORDS.notYou, 'IMPORT_NOT_YOU', userId, 400);
        const holders = new Map(list(obj(s.summary).holders).map((h) => [h.id, h.discord_id]));
        const ticks = Array.isArray(raw.ticks) ? [...new Set(raw.ticks as unknown[])] : [];
        if (ticks.some((id) => !holders.has(id))) throw refuse(WORDS.ticks, 'IMPORT_TICKS', userId);
        failed = null;
        started = true;
        securityAudit({ event: 'org_import.started', outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:import_run' });
        void importNow(userId, str(s.export), str(s.digest), ticks.map((id) => ({ id, discord_id: holders.get(id) })));
    } finally {
        if (!started) setImportStep(null);
    }
    return stateFor(userId);
}

/** Forgets the file that is waiting, and its pictures. */
export async function startOver(userId: number): Promise<ImportState> {
    await mustBeAdmin(userId, 'org_import.denied');
    notWhileBusy(userId);
    failed = null;
    valueOf(await importCall('clear'), userId);
    await forgetQuietly();
    return stateFor(userId);
}
/** Takes the functions and everything that was sent out of the database. */
export async function closeImport(userId: number): Promise<ImportState> {
    await mustBeAdmin(userId, 'org_import.denied');
    notWhileBusy(userId);
    failed = null;
    const a = await importCall('remove');
    if (a.is !== 'gone') valueOf(a, userId);
    await forgetQuietly();
    log.info('the import was closed; its functions are out of the database', { userId });
    return stateFor(userId);
}
async function forgetQuietly(but: string | null = null): Promise<void> {
    await forgetPictures(but).catch((e: unknown) => { log.warn('waiting pictures of an import were not removed; the weekly clean-up takes them', { err: e }); });
}

// ── The import itself ─────────────────────────────────────────────────────────

/**
 * The row that says an import is under way: written before anything else is touched, and what the next start finishes. `fresh`: the org is
 * in, and the process that starts next has seen nothing of what was here before.
 */
const MARKER = 'org_import_run';
interface Marker { exportId: string; at: string; wasClosed: boolean; fresh?: boolean }
async function readMarker(): Promise<Marker | null> {
    const { settings, origin } = await readPlatformSettingsUncached();
    if (origin !== 'fresh') throw new Error('The settings could not be read.');
    const m = obj(settings[MARKER]);
    return str(m.exportId) === '' ? null : { exportId: str(m.exportId), at: str(m.at), wasClosed: m.wasClosed === true, fresh: m.fresh === true };
}
async function until(what: string, act: () => Promise<unknown>): Promise<void> {
    for (let wait = 1_000; ; wait = Math.min(wait * 2, 30_000)) {
        try { await act(); return; } catch (e) { log.warn(`${what} did not go through and is tried again`, { err: e }); }
        await pause(wait);
    }
}

async function importNow(userId: number, exportId: string, digest: string, ticks: unknown[]): Promise<void> {
    let why: Refusal = { words: WORDS.unready, code: 'IMPORT_UNREADY' };
    let marker: Marker | null = null;
    try {
        const { settings, origin } = await readPlatformSettingsUncached();
        if (origin !== 'fresh') throw new Error('The settings could not be read.');
        marker = { exportId, at: new Date().toISOString(), wasClosed: settings.maintenance_mode === true };
        await writePlatformSettingsTogether({ [MARKER]: { ...marker } });
        if (!marker.wasClosed) await closeNow(CLOSED_WORDS);
        why = { words: WORDS.pictures, code: 'IMPORT_PICTURES' };
        const pictures = await placePictures(exportId);
        why = { words: WORDS.unexpected, code: 'IMPORT_UNEXPECTED' };
        setImportStep('records');
        log.info('the import is running');
        let a: Answer;
        for (let go = 1; ; go += 1) {
            a = await importCall('run', { p_by: userId, p_export: exportId, p_digest: digest, p_ticks: ticks, p_pictures: pictures });
            if (a.is !== 'refused' || a.code !== 'IMPORT_WRITING' || go === 3) break;
            await pause(2_000 * go);
        }
        if (a.is === 'done') return await cameIn(marker);
        if (a.is === 'refused') why = a;
        else {
            // No answer, or the functions are not there: what the database has says which.
            if (await settle(exportId)) return await cameIn(marker);
            why = { words: WORDS.lost, code: 'IMPORT_LOST' };
        }
    } catch (e) {
        log.error('the import stopped before its records', { err: e });
    }
    await cameNot(marker, why);
}

/**
 * Whether the org came in, for an import whose answer is not known. Emptying the parts is the question: while the import runs the
 * database is busy, afterwards the functions are gone, and once it has emptied them no late call can import anything any more.
 */
async function settle(exportId: string): Promise<boolean> {
    setImportStep('settling');
    for (let gone = 0; ; ) {
        const a = await importCall('clear');
        if (a.is === 'done' || a.is === 'gone') {
            const mark = await importedMark().catch(() => undefined);
            if (mark?.exportId === exportId) return true;
            if (mark !== undefined && a.is === 'done') return false;
            // Closed by somebody, or over after two days. Asked again, as PostgREST may be a moment behind.
            if (mark !== undefined) gone += 1;
            if (gone === 3) return false;
        }
        await pause(3_000);
    }
}

/** The org is in. Everybody is signed out, and the server starts again: what it holds in memory is of the server from before. */
async function cameIn(marker: Marker): Promise<void> {
    log.info('the org was imported; everybody is signed out and the server starts again');
    await until('signing everybody out after the import', () => writeForceLogout(new Date().toISOString(), null));
    await startAgain(marker);
}
async function startAgain(marker: Marker): Promise<void> {
    setImportStep('restarting');
    await until('writing down that the org is in', () => writePlatformSettingsTogether({ [MARKER]: { ...marker, fresh: true } }));
    askRestart();
}
/** Nothing came in. The site is as it was, and the file still waits where the database kept it. */
async function cameNot(marker: Marker | null, why: Refusal): Promise<void> {
    if (marker !== null) {
        await takeBackPictures(marker.exportId).catch((e: unknown) => { log.warn('pictures of an import that did not go through were not removed; the weekly clean-up takes them', { err: e }); });
        await until('opening the site after the import', async () => {
            if (!marker.wasClosed) await openNowAgain();
            await writePlatformSettingsTogether({ [MARKER]: null });
        });
    }
    // The question whether it came in has emptied the file.
    if (why.code === 'IMPORT_LOST' || why.code === 'IMPORT_STOPPED') await forgetQuietly();
    fail(why);
    setImportStep(null);
    log.warn('the import did not go through; nothing was changed', { code: why.code });
}

// ── The next start, and every hour ────────────────────────────────────────────

/** Ends what a server that was stopped during an import left behind: finished if the org came in, taken back if it did not. */
export async function finishImport(): Promise<void> {
    let marker: Marker | null = null;
    setImportStep('settling');
    await until('looking for an import that was under way', async () => { marker = await readMarker(); });
    if (marker !== null) await finish(marker);
    else setImportStep(null);
}
async function finish(marker: Marker): Promise<void> {
    if (!marker.fresh) {
        log.warn('the server stopped during an import; it is settled now');
        // It may have come in after this process had begun to read: this one, too, could hold what was before.
        if (await settle(marker.exportId)) await cameIn(marker);
        else await cameNot(marker, { words: WORDS.stopped, code: 'IMPORT_STOPPED' });
        return;
    }
    await forgetQuietly();
    await until('opening the site after the import', async () => {
        if (!marker.wasClosed) await openNowAgain();
        await writePlatformSettingsTogether({ [MARKER]: null });
    });
    setImportStep(null);
    log.info('the import is finished; the site is open');
}

/** Asking is enough: after two days the first call takes the functions away. Pictures of a file that is gone go with it. */
export async function lookAtImport(): Promise<void> {
    if (importStep() !== null) return;
    const a = await importCall('state');
    if (importStep() !== null) return;
    if (a.is === 'done') await forgetQuietly(str(a.value.export) || null);
    else if (a.is === 'gone') await forgetQuietly();
}

/** Once the site is open. */
export function startImportLook(): void {
    const look = () => { void lookAtImport().catch((e: unknown) => { log.warn('the look at the import did not go through', { err: e }); }); };
    void finishImport().catch((e: unknown) => { log.error('an import that was under way could not be settled', { err: e }); });
    setTimeout(look, 120_000).unref();
    setInterval(look, 3_600_000).unref();
}
