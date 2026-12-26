import type { HydratedOperation, IntelBulletin, WikiPage, WikiWantedView } from '../../../types';
import { headOpName, isClassifiedOperation, shortOpName, type ClassifiedOpFacts } from '../../views/operations/centre/centreModel';
import { isClassifiedPage } from '../../views/wiki/reader/wikiReaderModel';
import type { HeldCandidate } from '../../../lib/capture/heldClassified';

/**
 * What the classified net is built from: the title or name of every record the browser holds whose content is gated by a
 * clearance or a caveat, taken when a report sheet opens, from the same places and at the same moment as the roster net's
 * names (ReportSheetHost), never from the sheet.
 *
 * - a classified operation (the operations store; centreModel isClassifiedOperation: a clearance or a caveat, a PIN
 *   operation, a draft): its name, and the heads the centre cuts it to ("OP KESTREL", "KESTREL": an overlap, a refusal);
 * - a wiki page with a classification or a limiting marker (the wiki tree): its title;
 * - every Intelligence bulletin live in the store: its title (Intelligence is rule 1 whatever its level);
 * - what a screen's own read holds (lib/capture/heldClassified.ts): every Intelligence read's subject handles and titles, a
 *   Wanted label only a classified page gives; and a candidate (a recent wiki page or operation), in the net when the store
 *   holds it classified or does not hold it at all (fail closed). A wiki tree no screen has followed since it was read may
 *   call a page open that is classified now, so it calls none open: every wiki candidate is netted, and the tree's
 *   classified titles stand.
 *
 * The net itself (frameNets.ts classifiedPattern) takes the roster net's floor and rules: under three characters is too
 * common to net, matched whole and without case.
 */
export interface ClassifiedStores {
    operations?: readonly (Pick<HydratedOperation, 'id' | 'name'> & ClassifiedOpFacts)[] | null;
    wikiPages?: readonly Pick<WikiPage, 'id' | 'title' | 'classificationLevel' | 'limitingMarkers'>[] | null;
    bulletins?: readonly Pick<IntelBulletin, 'title'>[] | null;
    held?: readonly string[] | null;
    candidates?: readonly HeldCandidate[] | null;
    /** False when the wiki tree is held but no screen has followed it since it was read (useSubsetCurrent). */
    wikiCurrent?: boolean;
}

/** An operation's name and the heads the centre cuts it to (centreModel headOpName, shortOpName), each once. */
const opNamesOf = (name: string): string[] => [...new Set([name, headOpName(name), shortOpName(name)])];

export function classifiedTitlesOf(s: ClassifiedStores): string[] {
    const out: string[] = [];
    for (const op of s.operations ?? []) if (op && isClassifiedOperation(op) && typeof op.name === 'string') out.push(...opNamesOf(op.name));
    for (const p of s.wikiPages ?? []) if (p && isClassifiedPage(p) && typeof p.title === 'string') out.push(p.title);
    for (const b of s.bulletins ?? []) if (b && typeof b.title === 'string') out.push(b.title);
    for (const w of s.held ?? []) if (typeof w === 'string') out.push(w);
    if ((s.candidates ?? []).length > 0) {
        const ops = new Map((s.operations ?? []).filter(Boolean).map((op) => [op.id, op] as const));
        const pages = new Map((s.wikiCurrent === false ? [] : s.wikiPages ?? []).filter(Boolean).map((p) => [p.id, p] as const));
        for (const c of s.candidates ?? []) {
            const op = c.kind === 'operation' ? ops.get(c.id) : undefined;
            const page = c.kind === 'wiki' ? pages.get(c.id) : undefined;
            const open = c.kind === 'operation' ? op !== undefined && !isClassifiedOperation(op) : page !== undefined && !isClassifiedPage(page);
            if (!open) out.push(c.title);
        }
    }
    return out;
}

/**
 * What Wanted holds for the net: a red link's label and a source's title wherever a source is not a page the tree knows to be
 * open (a classified page's body gave those words; a source the tree has not read is taken as classified).
 */
export function wantedHeldWords(view: Pick<WikiWantedView, 'entries'>, pages: readonly Pick<WikiPage, 'id' | 'classificationLevel' | 'limitingMarkers'>[]): string[] {
    const open = new Set(pages.filter((p) => !isClassifiedPage(p)).map((p) => p.id));
    const out: unknown[] = [];
    for (const e of view.entries) {
        const sources = Array.isArray(e?.sources) ? e.sources : [];
        const closed = sources.filter((src) => !open.has(src?.id));
        if (sources.length > 0 && closed.length === 0) continue;
        out.push(e?.label, ...closed.map((src) => src?.title));
    }
    return out.filter((w): w is string => typeof w === 'string');
}
