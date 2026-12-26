// The pure measures behind the Logistics kit parts (Comb, LevelBar, Dial, PlaceLabel): no React, so the component
// files export components only and a test or a server module can read the same rules.

/** The four conditions a kit unit is in, in the shelf's words. */
export type CombCondition = 'good' | 'worn' | 'damaged' | 'broken';
export const COMB_CONDITIONS: readonly CombCondition[] = ['good', 'worn', 'damaged', 'broken'];

/** One tooth per unit up to this many; past it a tooth would be a rounding, so the comb draws a proportion instead. */
export const COMB_MAX_TEETH = 24;

const grouped = (n: number): string => n.toLocaleString('en-GB');
const count = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** Units held over every condition. */
export function combTotal(held: Partial<Record<CombCondition, number>>): number {
    return COMB_CONDITIONS.reduce((sum, c) => sum + count(held[c]), 0);
}

/** "4 good · 2 worn · 1 damaged" (conditions with none are left out); "None held" when there is nothing. */
export function conditionWords(held: Partial<Record<CombCondition, number>>): string {
    const parts = COMB_CONDITIONS.filter((c) => count(held[c]) > 0).map((c) => `${grouped(count(held[c]))} ${c}`);
    return parts.length > 0 ? parts.join(' · ') : 'None held';
}

/** Does this comb draw one tooth per unit? Only when every unit and every empty slot to the level fits. */
export function combFits(total: number, level: number | null | undefined, max = COMB_MAX_TEETH): boolean {
    return Math.max(total, level && level > 0 ? level : 0) <= Math.min(max, COMB_MAX_TEETH);
}

export type LevelTone = 'ok' | 'warn' | 'risk' | 'neutral';

const groupedLevel = (n: number): string => n.toLocaleString('en-GB');

/**
 * The hue of a holding against its level: at or above it ok; below it warn; at a quarter of it or less risk ("red
 * near empty"). No level is neutral, never short.
 */
export function levelTone(held: number, level: number | null): LevelTone {
    if (level === null || !Number.isFinite(level) || level <= 0) return 'neutral';
    if (held >= level) return 'ok';
    return held <= level / 4 ? 'risk' : 'warn';
}

/** "1,240 of 3,000 SCU", or "1,240 SCU · No level". The figures, never a percentage (1o: a proportion said as one). */
export function levelWords(held: number, level: number | null, unit?: string | null): string {
    const u = unit ? ` ${unit}` : '';
    if (level === null || !Number.isFinite(level) || level <= 0) return `${groupedLevel(held)}${u} · No level`;
    return `${groupedLevel(held)} of ${groupedLevel(level)}${u}`;
}

/** The arc in degrees: `value / max` of a turn, clamped to [0, 360]; nothing to measure against is an empty ring. */
export function dialArc(value: number, max: number): number {
    if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
    return Math.min(360, Math.max(0, (value / max) * 360));
}

/** The path's stops, trimmed; separators are ">" in the catalogue. */
export function pathStops(path: string | null | undefined): string[] {
    if (!path) return [];
    return path.split('>').map((s) => s.trim()).filter(Boolean);
}

/**
 * "Grim HEX · Bay 3": the catalogue's last stop, then the org's own name, said once when they are the same
 * ("Area18" pinned to Area18). Unpinned, the org's name alone.
 */
export function placeLine(name: string, path: string | null | undefined): string {
    const stops = pathStops(path);
    const leaf = stops[stops.length - 1];
    if (!leaf || leaf.toLowerCase() === name.trim().toLowerCase()) return name;
    return `${leaf} · ${name}`;
}


/** The ageing stain's span: a wait this long or longer reaches the right end, the worst hue (1o). */
export const STAIN_SPAN_DAYS = 14;

/** How far along the stain a wait of `days` reaches, 0 to 1; a wait of a day or less still shows a sliver. */
export function stainReach(days: number, span = STAIN_SPAN_DAYS): number {
    if (!Number.isFinite(days) || days <= 0) return 0.04;
    return Math.min(1, Math.max(0.04, days / Math.max(1, span)));
}
