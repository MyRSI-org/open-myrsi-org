// Each gates every page with private.wiki_page_readable (the level within the reader's, every caveat held) IN the same step
// as the match or the group, then cuts at p_limit (1 to 50, default 20) + 1.
//
// Search's text model: a word is a run of letters and digits, lower-cased (no stemming; 'english' stems in SQL). The query
// is cut to 200 characters, then every word must appear (websearch's AND); the page's own match is its title and summary;
// each section's is its heading and words; the best section per page by rank (the count of query words it and the page's
// own match hold), then the lowest ord; ranked, then the most recently updated, then id.
import type { Row } from './wikiWorld';

type Tables = Record<string, Row[]>;
const words = (s: unknown): string[] => (typeof s === 'string' ? s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [] : []);
const clampLimit = (raw: unknown): number => Math.min(Math.max(Number(raw ?? 20) || 20, 1), 50);

function readableIn(t: Tables, a: Record<string, unknown>) {
    const level = Math.max(Number(a.p_level ?? 0) || 0, 0);
    const held = (Array.isArray(a.p_held) ? a.p_held : []).filter((x) => x !== null && x !== undefined).map(Number);
    const caveats = t.wiki_page_limiting_markers ?? [];
    return (p: Row) => (Number(p.classification_level ?? 0) || 0) <= level && !caveats.some((m) => m.page_id === p.id && !held.includes(Number(m.marker_id)));
}

export function wikiSearchModel(t: Tables, a: Record<string, unknown>): { data: unknown; error: null } {
    const org = String(a.p_org);
    const q = [...new Set(words(Array.from(String(a.p_q ?? '')).slice(0, 200).join('')))];
    if (q.length === 0) return { data: [], error: null };
    const readable = readableIn(t, a);
    const hits = (ws: string[]) => q.every((w) => ws.includes(w));
    const score = (ws: string[]) => ws.filter((w) => q.includes(w)).length;
    const pages = (t.wiki_pages ?? []).filter((p) => p.organization_id === org);
    const sections = (t.wiki_page_sections ?? []).filter((s) => s.organization_id === org);
    const best: Array<{ p: Row; s: Row | null; rank: number }> = [];
    for (const p of pages) {
        const own = [...words(p.title), ...words(p.summary)];
        const cands: Array<{ ord: number; s: Row | null }> = [];
        for (const s of sections.filter((x) => x.page_id === p.id)) if (hits([...words(s.heading), ...words(s.body_text)])) cands.push({ ord: Number(s.ord), s });
        if (hits(own) && !cands.some((c) => c.ord === 0)) cands.push({ ord: 0, s: sections.find((x) => x.page_id === p.id && Number(x.ord) === 0) ?? null });
        if (cands.length === 0 || !readable(p)) continue;
        const ranked = cands.map((c) => ({ ...c, rank: score(own) + (c.s ? score([...words(c.s.heading), ...words(c.s.body_text)]) : 0) }))
            .sort((x, y) => y.rank - x.rank || x.ord - y.ord);
        best.push({ p, s: ranked[0].s, rank: ranked[0].rank });
    }
    best.sort((x, y) => y.rank - x.rank || (String(x.p.updated_at) < String(y.p.updated_at) ? 1 : String(x.p.updated_at) > String(y.p.updated_at) ? -1 : 0)
        || (String(x.p.id) < String(y.p.id) ? -1 : String(x.p.id) > String(y.p.id) ? 1 : 0));
    const codes = (id: unknown) => (t.wiki_page_limiting_markers ?? []).filter((m) => m.page_id === id)
        .map((m) => (t.security_limiting_markers ?? []).find((x) => x.id === m.marker_id)?.code).filter((c): c is string => typeof c === 'string').sort();
    const snippet = (s: Row | null): string => {
        const text = String(s?.body_text ?? '').replace(/[]/g, '');
        const toks = text.split(/\s+/).filter(Boolean);
        const at = Math.max(0, toks.findIndex((w) => words(w).some((x) => q.includes(x))));
        return toks.slice(Math.max(0, at - 5), Math.max(0, at - 5) + 30).map((w) => (words(w).some((x) => q.includes(x)) ? `${w}` : w)).join(' ');
    };
    const rows = best.slice(0, clampLimit(a.p_limit) + 1).map(({ p, s }) => ({
        page_id: p.id, title: p.title, template: p.template ?? 'plain', classification_level: Number(p.classification_level ?? 0) || 0, caveat_codes: codes(p.id),
        heading_id: s?.heading_id ?? null, heading: s?.heading ?? null, snippet: snippet(s),
    }));
    return { data: rows, error: null };
}

export function wikiWritersModel(t: Tables, a: Record<string, unknown>): { data: unknown; error: null } {
    const org = String(a.p_org);
    const readable = readableIn(t, a);
    const by = new Map<number, { n: number; last: string }>();
    for (const c of t.wiki_page_contributors ?? []) {
        if (c.organization_id !== org) continue;
        const p = (t.wiki_pages ?? []).find((x) => x.id === c.page_id && x.organization_id === org);
        if (!p || !readable(p)) continue;
        const prev = by.get(Number(c.user_id));
        const at = String(c.last_at);
        by.set(Number(c.user_id), { n: (prev?.n ?? 0) + 1, last: prev && prev.last > at ? prev.last : at });
    }
    const rows = [...by.entries()].map(([user_id, v]) => ({ user_id, page_count: v.n, last_at: v.last }))
        .sort((x, y) => (x.last_at < y.last_at ? 1 : x.last_at > y.last_at ? -1 : x.user_id - y.user_id))
        .slice(0, clampLimit(a.p_limit) + 1);
    return { data: rows, error: null };
}
