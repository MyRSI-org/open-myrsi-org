// It follows the SQL step for step: the argument checks, the source (its row and the texts it holds), the rows' own refusals (an object each, a nid once, a page target
// the org's page), the source's row the org's, the texts the save leaves as it read them (else TEXT_MOVED), then the text and the rows replaced by nid, ALL OR NOTHING: a
// failure after the text (the table's checks, or `failOn('wiki_page_links', 'upsert')`, the same failure the old two-step writer met) puts every row back as it was, as
// the transaction's rollback does. The SQL itself is proved on PGlite by the lane's 052-proof; this model only lets the TypeScript before it be tested end to end.
import type { Row, PgError, World } from './wikiWorld';

type Answer = { data: unknown; error: PgError | null };
const refuse = (code: string, message: string): Answer => ({ data: null, error: { code, message } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TO_KINDS = new Set(['page', 'operation', 'member', 'unit', 'hull', 'subject', 'record', 'request', 'course', 'ship', 'blueprint', 'item']);
const NID = /^[A-Za-z0-9_-]{6,32}$/;

/** 034's table checks on one row, as Postgres would refuse it (23514). */
function rowChecks(r: Row): boolean {
    const toId = r.to_id as string | null, label = r.label as string | null, removed = r.removed === true;
    if (typeof r.nid !== 'string' || !NID.test(r.nid)) return false;
    if (typeof r.to_kind !== 'string' || !TO_KINDS.has(r.to_kind)) return false;
    if (toId !== null && (toId.length < 1 || toId.length > 128 || (r.to_kind === 'page' && !UUID.test(toId)))) return false;
    if (label !== null && (label.length < 1 || label.length > 200)) return false;
    if (label !== null && !(r.to_kind === 'page' && toId === null)) return false;
    if (toId === null && label === null && !removed) return false;
    if (removed && (label !== null || toId !== null)) return false;
    return true;
}

export function wikiWriteTextSourceModel(world: World, a: Record<string, unknown>): Answer {
    const t = world.tables;
    const org = a.p_org as string | null, kind = a.p_from_kind as string | null, fromId = a.p_from_id as string | null;
    const texts = a.p_texts as Record<string, unknown> | null, links = a.p_links as unknown, expected = a.p_expected as unknown;
    if (!org || !kind || !fromId || texts === null || texts === undefined || links === null || links === undefined || expected === null || expected === undefined) {
        return refuse('22004', 'wiki_write_text_source: every argument is required');
    }
    if (typeof texts !== 'object' || Array.isArray(texts) || Object.keys(texts).length === 0) return refuse('22023', 'wiki_write_text_source: p_texts is an object naming at least one text');
    if (typeof expected !== 'object' || Array.isArray(expected)) return refuse('22023', 'wiki_write_text_source: p_expected is an object');
    if (!Array.isArray(links)) return refuse('22023', 'wiki_write_text_source: p_links is an array');
    if (links.length > 1000) return refuse('22023', 'wiki_write_text_source: a source holds at most 1,000 links');
    let cols: string[];
    let table: 'users' | 'operations';
    let key: unknown;
    if (kind === 'op_order' || kind === 'debrief') {
        if (!UUID_ANY_CASE.test(fromId)) return refuse('22023', 'wiki_write_text_source: p_from_id is not an operation id');
        cols = kind === 'op_order' ? ['description', 'situation', 'roe'] : ['aar_summary'];
        table = 'operations';
        key = fromId.toLowerCase();
    } else if (kind === 'staff_note') {
        const m = /^(admin|personnel):([1-9][0-9]{0,8})$/.exec(fromId);
        if (!m) return refuse('22023', 'wiki_write_text_source: p_from_id is not a staff note');
        cols = [m[1] === 'admin' ? 'admin_notes' : 'personnel_notes'];
        table = 'users';
        key = Number(m[2]);
    } else {
        return refuse('22023', `wiki_write_text_source: ${kind} is not a text source`);
    }
    for (const [k, v] of Object.entries(texts)) {
        if (!cols.includes(k)) return refuse('22023', `wiki_write_text_source: ${kind} has no text ${k}`);
        if (v !== null && typeof v !== 'string') return refuse('22023', `wiki_write_text_source: ${k} is text or null`);
    }
    const held = expected as Record<string, unknown>;
    for (const [k, v] of Object.entries(held)) {
        if (!cols.includes(k) || k in texts) return refuse('22023', `wiki_write_text_source: ${k} is not a text this save leaves`);
        if (v !== null && typeof v !== 'string') return refuse('22023', `wiki_write_text_source: ${k} is text or null`);
    }
    if (cols.some((c) => !(c in texts) && !(c in held))) return refuse('22023', 'wiki_write_text_source: every text of the source is written or expected');
    const rows = links as unknown[];
    if (rows.some((r) => typeof r !== 'object' || r === null || Array.isArray(r))) return refuse('22023', 'wiki_write_text_source: each link row is an object');
    const typed = rows as Row[];
    const nids = typed.map((r) => r.nid).filter((n) => n !== null && n !== undefined);
    if (new Set(nids).size !== nids.length) return refuse('22023', 'wiki_write_text_source: a nid appears twice in p_links');
    const pages = t.wiki_pages ?? [];
    for (const r of typed) {
        if (r.to_kind !== 'page' || r.to_id === null || r.to_id === undefined) continue;
        const id = String(r.to_id);
        if (!UUID.test(id) || !pages.some((p) => p.id === id && p.organization_id === org)) return refuse('P0001', 'NOT_IN_ORG');
    }
    const source = (t[table] ?? []).find((r) => (table === 'operations' ? String(r.id).toLowerCase() === key : r.id === key) && r.organization_id === org);
    if (!source) return refuse('P0001', 'NOT_IN_ORG');
    if (Object.entries(held).some(([k, v]) => (source[k] ?? null) !== v)) return refuse('P0001', 'TEXT_MOVED');

    // The transaction: the text, then the rows; any failure after the text puts both back.
    const textBefore = Object.fromEntries(cols.map((c) => [c, source[c]]));
    const linksBefore = (t.wiki_page_links ?? []).map((l) => ({ ...l }));
    const rollback = (error: PgError): Answer => {
        Object.assign(source, textBefore);
        t.wiki_page_links = linksBefore;
        return { data: null, error };
    };
    for (const [k, v] of Object.entries(texts)) source[k] = v;
    const all = (t.wiki_page_links ??= []);
    const keep = new Set(typed.map((r) => r.nid));
    t.wiki_page_links = all.filter((l) => !(l.organization_id === org && l.from_kind === kind && l.from_id === fromId && !keep.has(l.nid)));
    const failed = world.failOn('wiki_page_links', 'upsert');
    if (failed) return rollback(failed);
    let nextId = Math.max(0, ...t.wiki_page_links.map((l) => Number(l.id) || 0)) + 1;
    for (const r of typed) {
        const vals = { to_kind: r.to_kind, to_id: r.to_id ?? null, label: r.label ?? null, removed: r.removed === true, required: false };
        if (!rowChecks({ nid: r.nid, ...vals })) return rollback({ code: '23514', message: 'new row for relation "wiki_page_links" violates check constraint' });
        const have = t.wiki_page_links.find((l) => l.organization_id === org && l.from_kind === kind && l.from_id === fromId && l.nid === r.nid);
        if (have) Object.assign(have, vals);
        else t.wiki_page_links.push({ id: nextId++, organization_id: org, from_kind: kind, from_page_id: null, from_id: fromId, nid: r.nid, created_at: '2026-11-21T00:00:00Z', ...vals });
    }
    return { data: { status: 'written', links: typed.length }, error: null };
}
