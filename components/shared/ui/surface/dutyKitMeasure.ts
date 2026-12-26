/**
 * The pure halves of the duty kit parts (CrewCard, CoverGrid), apart from the components so a screen can read them
 * without the markup (and fast refresh keeps the component files components only).
 */

/** What CrewCard's one line of facts reads (10b's order). */
export interface CrewFactsInput {
    kind: 'solo' | 'crew';
    crewCount?: number;
    capability?: string | null;
    /** The hull's name; null: No hull; absent: no hull part (not this viewer's to see). */
    hull?: string | null;
    net?: string | null;
    state: 'free' | 'tasked';
    taskedOn?: string | null;
}

/** The one mono line: a crew its count, hull and net; a solo Alone, its capability and its hull; tasked, where. */
export function crewCardFacts(p: CrewFactsInput): string[] {
    const facts: string[] = [];
    if (p.kind === 'crew') {
        if (typeof p.crewCount === 'number') facts.push(`${p.crewCount} crew`);
    } else {
        facts.push('Alone');
        if (p.capability) facts.push(p.capability);
    }
    if (p.hull !== undefined) facts.push(p.hull ?? 'No hull');
    if (p.kind === 'crew' && p.net) facts.push(p.net);
    if (p.state === 'tasked' && p.taskedOn) facts.push(`On ${p.taskedOn}`);
    return facts;
}

/** The gaps on a cover: the screen's head says it ("3 gaps"). */
export function coverGapCount(lines: readonly { cells: readonly { state: string }[] }[]): number {
    return lines.reduce((n, l) => n + l.cells.filter((c) => c.state === 'gap').length, 0);
}
