/**
 * A widget's title in prose: "MY ASSIGNED WORK" → "My assigned work". A module's own name keeps its capitals ("People
 * Ops").
 */
const PROPER: Readonly<Record<string, string>> = { 'PEOPLE OPS': 'People Ops' };

export const proseTitle = (title: string): string => PROPER[title] ?? title.charAt(0).toUpperCase() + title.slice(1).toLowerCase();
