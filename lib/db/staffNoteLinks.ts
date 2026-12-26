// `[[` in the member record's two staff notes.
//   - Each note is its OWN link source (`staff_note`, from id `admin:<member>` / `personnel:<member>`), since each is read
//     under its own rule (lib/db/userFilters.ts mayReadStaffNote): a link row says which note holds it, so Linked from can
//     ask that note's rule. The save (updateUser, admin:update_user) plans a note sent with planTextLinks as the writer
//     (a writer of another org makes no link) and writes a walked note and its rows as ONE (writeTextAndLinks, 052: the
//     member's row and every page target this org's, a failure leaving the old note and the old rows). A note that is neither text nor null is refused before anything is written. A member's
//     delete keeps both notes' rows with the notes on the kept row (a returning member's links read and save whole);
//     Linked from reads no removed member's note.
//   - Every read that sends a note (the roster, user_detail, the self record at boot and sign-in, the member record)
//     replaces it with the reader's projection (projectStaffNotesForReader), AFTER the strip: only a note the strip left,
//     and the projection asks the note's rule again, so a reader who may not read a note gets neither it nor its links.
//   - Linked from's Staff notes (readStaffNoteBacklinks): the members whose note holds a live link to the page, each note
//     only where the reader could read it; any other is dropped uncounted.
import { writeTextAndLinks, WIKI_BACKLINK_ROWS_MAX, type WikiLinkRowWrite } from './wikiLinks.js';
import { planTextLinks, projectTextsForReader, withheldSegmentsOf, OUTSIDER_TEXT_MODE, type WikiTextItem } from './wikiTextLinks.js';
import { editableTextOf } from '../wiki/textTokens.js';
import { mayReadStaffNote, projectSelf, STAFF_NOTE_FIELDS } from './userFilters.js';
import { getSystemRoles } from './common.js';
import { selectFrom, rowsOf, type PgQuery } from './intel/reads/common.js';
import type { WikiViewerCtx } from './wikiGate.js';
import { log as baseLog } from '../log.js';
import type { StaffNoteField, StaffNoteLinks, User, WikiStaffNoteBacklink, WikiStaffNoteBacklinks } from '../../types.js';

const log = baseLog.child({ module: 'db.staffNoteLinks' });

type NoteViewer = (WikiViewerCtx & { organizationId?: string | null }) | null | undefined;

const SOURCE_WORD: Readonly<Record<StaffNoteField, string>> = Object.freeze({ adminNotes: 'admin', personnelNotes: 'personnel' });
const SOURCE_RE = /^(admin|personnel):([1-9][0-9]{0,9})$/;

/** A note's link source id. */
export const staffNoteSourceId = (field: StaffNoteField, memberId: number): string => `${SOURCE_WORD[field]}:${memberId}`;

/** A source id back to its note and member, or null. */
export function staffNoteOfSource(fromId: unknown): { field: StaffNoteField; memberId: number } | null {
    const m = typeof fromId === 'string' ? SOURCE_RE.exec(fromId) : null;
    if (!m) return null;
    const memberId = Number(m[2]);
    return Number.isSafeInteger(memberId) ? { field: m[1] === 'admin' ? 'adminNotes' : 'personnelNotes', memberId } : null;
}

/** The writer as the walk reads them: a member of the note's own org, else nobody (a new link then saves as words). */
const writerIn = (organizationId: string, writer: NoteViewer): WikiViewerCtx | null =>
    (writer && writer.organizationId === organizationId ? writer : null);

const holdsLinks = (t: unknown): boolean => typeof t === 'string' && t.includes('[[');

/** The refusal of a staff note that is neither text nor null. */
export const STAFF_NOTE_NOT_TEXT_WORDS = 'A staff note must be text.';

/**
 * Refuses a note sent as anything but text or null (an array, a number, an object): PostgREST would store its JSON text
 * in the column with no walk of its links. updateUser asks it before anything is written; the save plan asks it again.
 */
export function assertStaffNotesText(sent: Partial<Record<StaffNoteField, unknown>>): void {
    for (const field of STAFF_NOTE_FIELDS) {
        const v = sent[field];
        if (v !== undefined && v !== null && typeof v !== 'string') throw new Error(STAFF_NOTE_NOT_TEXT_WORDS);
    }
}

// ── The save ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StaffNoteSavePlan {
    /** Each note sent, as it will be stored (null kept null); absent for a note not sent or not walked. */
    texts: Partial<Record<StaffNoteField, string | null>>;
    /** Each walked note's rows (written with the note by writeStaffNotes). */
    rows: Partial<Record<StaffNoteField, WikiLinkRowWrite[]>>;
}

/**
 * The save path of a member's staff notes: `sent` holds only the notes this save writes (a string, or null to clear),
 * `stored` each as it is stored. A note is walked when it, or the note it replaces, holds a token: as the writer, so a
 * kept token is its nid, a withheld one comes back by it and a new one lives only on a target of this org the writer may
 * see. Nothing is cut or cleaned (a note has no bound and no strip). Refuses a note that is neither text nor null, and
 * past the source's link cap; a failed read throws.
 */
export async function planStaffNoteSave(
    organizationId: string,
    writer: NoteViewer,
    memberId: number,
    sent: Partial<Record<StaffNoteField, string | null>>,
    stored: Partial<Record<StaffNoteField, string | null | undefined>>,
): Promise<StaffNoteSavePlan> {
    if (!organizationId) throw new Error('planStaffNoteSave: organizationId is required');
    assertStaffNotesText(sent);
    const out: StaffNoteSavePlan = { texts: {}, rows: {} };
    for (const field of STAFF_NOTE_FIELDS) {
        if (!(field in sent)) continue;
        const text = sent[field];
        if (text === undefined) continue;
        if (!holdsLinks(text) && !holdsLinks(stored[field])) continue;
        const plan = await planTextLinks(organizationId, writerIn(organizationId, writer), 'staff_note', staffNoteSourceId(field, memberId),
            [{ stored: stored[field] ?? null, sent: text }]);
        out.texts[field] = text === null ? null : (plan.texts[0] ?? '');
        out.rows[field] = plan.rows;
    }
    return out;
}

/** Each note's column. */
export const STAFF_NOTE_COLUMN: Readonly<Record<StaffNoteField, 'admin_notes' | 'personnel_notes'>> = Object.freeze({ adminNotes: 'admin_notes', personnelNotes: 'personnel_notes' });

/**
 * Each walked note with its rows, as one write a note (writeTextAndLinks, 052): a failure leaves that note and its rows as
 * they were; two saves of one note leave one save's note with its own rows. Org-scoped inside (NOT_IN_ORG, a SecurityDenial).
 */
export async function writeStaffNotes(organizationId: string, memberId: number, plan: StaffNoteSavePlan): Promise<void> {
    for (const field of STAFF_NOTE_FIELDS) {
        const rows = plan.rows[field];
        if (!rows) continue;
        await writeTextAndLinks(organizationId, 'staff_note', staffNoteSourceId(field, memberId), { [STAFF_NOTE_COLUMN[field]]: plan.texts[field] ?? null }, rows);
    }
}

// ── The reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** What carries a member's notes to a reader: a stripped User, or the member record's own note. */
export interface StaffNoteHolder {
    id?: number;
    adminNotes?: string;
    personnelNotes?: string;
    staffNoteLinks?: StaffNoteLinks;
    staffNoteLinksUnavailable?: true;
}

const dropNote = (holder: StaffNoteHolder, field: StaffNoteField): void => {
    delete holder[field];
    if (!holder.staffNoteLinks) return;
    delete holder.staffNoteLinks[field];
    if (Object.keys(holder.staffNoteLinks).length === 0) {
        delete holder.staffNoteLinks;
        delete holder.staffNoteLinksUnavailable;
    }
};

const setNote = (holder: StaffNoteHolder, field: StaffNoteField, segs: NonNullable<ReturnType<typeof withheldSegmentsOf>>, unavailable: boolean): void => {
    holder[field] = editableTextOf(segs);
    holder.staffNoteLinks = { ...(holder.staffNoteLinks ?? {}), [field]: segs };
    if (unavailable) holder.staffNoteLinksUnavailable = true;
};

/**
 * Each note of these holders as this reader may read it, in place: a note holding a link becomes the text as the reader's
 * editor round-trips it and its segments land in `staffNoteLinks`; a note with none is left as it is. Run AFTER the strip;
 * a note the reader may not read (mayReadStaffNote) is removed with its links, never projected. One batch for every note;
 * a reader of another org reads every link withheld. A failed read withholds every link (`staffNoteLinksUnavailable`,
 * logged), never the stored tokens, as does a note whose rows the batch's ceiling cut; a token with no row is withheld.
 */
export async function projectStaffNotesForReader(
    organizationId: string, viewer: NoteViewer, holders: ReadonlyArray<StaffNoteHolder | null | undefined>,
): Promise<void> {
    const items: Array<WikiTextItem & { holder: StaffNoteHolder; field: StaffNoteField }> = [];
    for (const holder of holders) {
        if (!holder) continue;
        for (const field of STAFF_NOTE_FIELDS) {
            const text = holder[field];
            if (!holdsLinks(text)) continue;
            if (!viewer || !mayReadStaffNote(field, typeof holder.id === 'number' && viewer.id === holder.id, viewer.permissions)) {
                dropNote(holder, field);
                continue;
            }
            // No member id, no source: every link withheld (a row-less token reads so anyway).
            const fromId = typeof holder.id === 'number' ? staffNoteSourceId(field, holder.id) : 'unknown';
            items.push({ holder, field, text, source: { fromKind: 'staff_note', fromId } });
        }
    }
    if (items.length === 0) return;
    let segments: Array<ReturnType<typeof withheldSegmentsOf>>;
    let failed = false;
    const cut = new Set<number>();
    try {
        if (!organizationId) throw new Error('projectStaffNotesForReader: organizationId is required');
        const mode = viewer && viewer.organizationId === organizationId ? { kind: 'reader' as const } : OUTSIDER_TEXT_MODE;
        segments = await projectTextsForReader(organizationId, viewer, items, mode, { onUnavailable: (i) => cut.add(i) });
    } catch (err) {
        log.warn('staff notes: the links could not be read; every link withheld', { organizationId: organizationId || null, err: err });
        segments = items.map((it) => withheldSegmentsOf(it.text));
        failed = true;
    }
    items.forEach((it, n) => {
        const segs = segments[n];
        if (segs) setNote(it.holder, it.field, segs, failed || cut.has(n));
    });
}

/** Every link of these holders' notes withheld, with no read (a degraded answer): never the stored tokens. */
export function withholdStaffNotes(holders: ReadonlyArray<StaffNoteHolder | null | undefined>): void {
    for (const holder of holders) {
        if (!holder) continue;
        for (const field of STAFF_NOTE_FIELDS) {
            const segs = holdsLinks(holder[field]) ? withheldSegmentsOf(holder[field]) : null;
            if (segs) setNote(holder, field, segs, true);
        }
    }
}

/** The member's own record (projectSelf) with their notes projected for them. */
export async function projectSelfForReader(user: User): Promise<User> {
    const out = projectSelf(user);
    if (out) await projectStaffNotesForReader(typeof user.organizationId === 'string' ? user.organizationId : '', user, [out]);
    return out;
}

/** projectSelf with every note link withheld (a degraded boot: no read). */
export function projectSelfWithheld(user: User): User {
    const out = projectSelf(user);
    if (out) withholdStaffNotes([out]);
    return out;
}

/** Linked from's Staff notes shown with the page (the rest counted in `more`). */
export const WIKI_STAFF_NOTE_BACKLINKS_SHOWN = 20;
const LINK_ROWS_PAGE = 1000;
const MEMBER_CHUNK = 200;
/** A member whose record names them nowhere, as Linked from names them (never dropped uncounted). */
export const STAFF_NOTE_MEMBER_UNNAMED = 'A member';

/**
 * The members whose admin notes or personnel notes hold a live link to this page, each note only where this reader could
 * read it: the note's rule (mayReadStaffNote, the roster strip's); a member removed reads no note. A reader on the system
 * Client ROLE ID reads none (a Client role that cannot be placed: Unavailable).
 * A member is named as their record names them (display name, then name), "A member" when it names none, never dropped.
 * By name, then id; 20 shown with `more` the readable rest of the rows read: at most WIKI_BACKLINK_ROWS_MAX link rows, and
 * `cut` when a further row was left unread (the list and `more` are then at least these). Called behind the page's own
 * read gate. A failure is Unavailable (logged), never an empty list.
 */
export async function readStaffNoteBacklinks(organizationId: string, viewer: WikiViewerCtx | null | undefined, pageId: string): Promise<WikiStaffNoteBacklinks> {
    if (!organizationId) throw new Error('readStaffNoteBacklinks: organizationId is required');
    if (!viewer) return { state: 'ok', items: [], more: 0, cut: false };
    const perms = viewer.permissions ?? [];
    const selfId = typeof viewer.id === 'number' ? viewer.id : null;
    const readsNote = (field: StaffNoteField, memberId: number): boolean => mayReadStaffNote(field, selfId === memberId, perms);
    try {
        const notes = new Map<number, { admin: boolean; personnel: boolean }>();
        let after: number | null = null;
        let read = 0;
        let cut = false;
        const linking = (): PgQuery => selectFrom('wiki_page_links', 'id, from_id').eq('organization_id', organizationId)
            .eq('from_kind', 'staff_note').eq('to_kind', 'page').eq('to_id', pageId).eq('removed', false);
        for (;;) {
            if (read >= WIKI_BACKLINK_ROWS_MAX) {
                // At the ceiling: cut only when a further row is there.
                cut = rowsOf<{ id: number }>(await linking().gt('id', after).order('id', { ascending: true }).limit(1), 'the staff notes linking the page').length > 0;
                break;
            }
            let q = linking();
            if (after !== null) q = q.gt('id', after);
            const page = rowsOf<{ id: number; from_id: string }>(await q.order('id', { ascending: true }).limit(LINK_ROWS_PAGE), 'the staff notes linking the page');
            if (page.length === 0) break;
            read += page.length;
            for (const r of page) {
                const note = staffNoteOfSource(r.from_id);
                if (!note || !readsNote(note.field, note.memberId)) continue;
                const s = notes.get(note.memberId) ?? { admin: false, personnel: false };
                if (note.field === 'adminNotes') s.admin = true; else s.personnel = true;
                notes.set(note.memberId, s);
            }
            after = page[page.length - 1].id;
        }
        if (notes.size === 0) return { state: 'ok', items: [], more: 0, cut };
        const clientRoleId = (await getSystemRoles(organizationId))?.client?.id ?? null;
        if (clientRoleId === null) throw new Error('the Client role could not be placed');
        if (viewer.roleId === clientRoleId) return { state: 'ok', items: [], more: 0, cut: false };
        const ids = [...notes.keys()];
        const items: WikiStaffNoteBacklink[] = [];
        for (let i = 0; i < ids.length; i += MEMBER_CHUNK) {
            const q = selectFrom('users', 'id, name, display_name').eq('organization_id', organizationId)
                .in('id', ids.slice(i, i + MEMBER_CHUNK)).is('deleted_at', null);
            for (const u of rowsOf<{ id: number; name: string | null; display_name: string | null }>(await q, 'the members whose notes link the page')) {
                const s = notes.get(Number(u.id));
                const name = u.display_name?.trim() || u.name?.trim() || STAFF_NOTE_MEMBER_UNNAMED;
                if (s) items.push({ memberId: Number(u.id), name, admin: s.admin, personnel: s.personnel });
            }
        }
        items.sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || a.memberId - b.memberId);
        return { state: 'ok', items: items.slice(0, WIKI_STAFF_NOTE_BACKLINKS_SHOWN), more: Math.max(0, items.length - WIKI_STAFF_NOTE_BACKLINKS_SHOWN), cut };
    } catch (err) {
        log.warn('wiki: the staff notes linking a page could not be read', { organizationId, err: err });
        return { state: 'unavailable' };
    }
}
