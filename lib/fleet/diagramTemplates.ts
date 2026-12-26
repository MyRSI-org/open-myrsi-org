/**
 * The diagrams the product ships ready to fill. Pure.
 *
 * Five, each with named groups (elements) and empty slots by role and size, never a hull: the three the design names
 * (Convoy order, Home defence rotation, Salvage screen), and Search and rescue task force and Mining wing. A diagram made
 * from one stores its `key` in `fleet_diagrams.from_template` (1 to 40). Each is a valid layout by `diagramLayoutProblems`
 * (tests/fleetPacketVocabulary).
 */
import type { CapabilityGroup } from './capability.js';
import type { HullSize } from './sizes.js';
import type { DiagramKind, DiagramLayout } from './diagrams.js';

export interface TemplateSlot { col: number; row: number; size: HullSize; capability: CapabilityGroup | null }
export interface TemplateElement { key: string; name: string; purpose: string; col: number; row: number; cols: number; rows: number; slots: readonly TemplateSlot[] }
export interface DiagramTemplate { key: string; name: string; kind: DiagramKind; elements: readonly TemplateElement[] }

const slot = (col: number, row: number, size: HullSize, capability: CapabilityGroup | null): TemplateSlot => ({ col, row, size, capability });

export const DIAGRAM_TEMPLATES: readonly DiagramTemplate[] = Object.freeze([
    {
        key: 'convoy_order', name: 'Convoy order', kind: 'formation',
        elements: [
            { key: 'screen', name: 'Screen ahead', purpose: 'Escort', col: 0, row: 0, cols: 12, rows: 2,
                slots: [slot(2, 0, 'small', 'escort'), slot(5, 0, 'small', 'escort'), slot(8, 0, 'small', 'escort')] },
            { key: 'convoy', name: 'Convoy', purpose: 'Cargo', col: 0, row: 3, cols: 12, rows: 4,
                slots: [slot(0, 3, 'large', 'transport_salvage'), slot(4, 3, 'large', 'transport_salvage'), slot(8, 3, 'large', 'transport_salvage'),
                    slot(0, 5, 'medium', 'transport_salvage'), slot(4, 5, 'medium', 'transport_salvage'), slot(8, 5, 'medium', 'transport_salvage')] },
            { key: 'rear', name: 'Rear guard', purpose: 'Escort', col: 0, row: 8, cols: 12, rows: 2,
                slots: [slot(2, 8, 'medium', 'escort'), slot(7, 8, 'medium', 'escort')] },
        ],
    },
    {
        key: 'home_defence_rotation', name: 'Home defence rotation', kind: 'task',
        elements: [
            { key: 'first', name: 'First watch', purpose: 'Patrol', col: 0, row: 0, cols: 8, rows: 3,
                slots: [slot(0, 0, 'small', 'escort'), slot(2, 0, 'small', 'escort'), slot(4, 0, 'small', 'escort'),
                    slot(0, 2, 'medium', 'escort'), slot(4, 2, 'medium', 'escort')] },
            { key: 'second', name: 'Second watch', purpose: 'Patrol', col: 9, row: 0, cols: 8, rows: 3,
                slots: [slot(9, 0, 'small', 'escort'), slot(11, 0, 'small', 'escort'), slot(13, 0, 'small', 'escort'),
                    slot(9, 2, 'medium', 'escort'), slot(13, 2, 'medium', 'escort')] },
            { key: 'reserve', name: 'Reserve', purpose: 'Standby', col: 0, row: 4, cols: 8, rows: 2,
                slots: [slot(0, 4, 'medium', 'escort'), slot(3, 4, 'medium', 'escort'), slot(6, 4, 'small', 'medical')] },
        ],
    },
    {
        key: 'salvage_screen', name: 'Salvage screen', kind: 'task',
        elements: [
            { key: 'salvage', name: 'Salvage', purpose: 'Recover the wreck', col: 0, row: 0, cols: 10, rows: 4,
                slots: [slot(0, 0, 'large', 'transport_salvage'), slot(4, 0, 'large', 'transport_salvage'),
                    slot(0, 2, 'medium', 'transport_salvage'), slot(4, 2, 'medium', 'transport_salvage')] },
            { key: 'screen', name: 'Screen', purpose: 'Keep it quiet', col: 0, row: 5, cols: 10, rows: 2,
                slots: [slot(1, 5, 'small', 'escort'), slot(3, 5, 'small', 'escort'), slot(5, 5, 'small', 'escort'), slot(7, 5, 'small', 'escort')] },
            { key: 'haul', name: 'Haul', purpose: 'Carry the take', col: 11, row: 0, cols: 4, rows: 2,
                slots: [slot(11, 0, 'large', 'transport_salvage')] },
        ],
    },
    {
        key: 'search_and_rescue', name: 'Search and rescue task force', kind: 'task',
        elements: [
            { key: 'search', name: 'Search', purpose: 'Find them', col: 0, row: 0, cols: 8, rows: 2,
                slots: [slot(0, 0, 'small', 'search_recovery'), slot(2, 0, 'small', 'search_recovery'), slot(4, 0, 'small', 'search_recovery'), slot(6, 0, 'small', 'search_recovery')] },
            { key: 'rescue', name: 'Rescue', purpose: 'Bring them home', col: 0, row: 3, cols: 8, rows: 2,
                slots: [slot(0, 3, 'medium', 'medical'), slot(3, 3, 'medium', 'medical'), slot(5, 3, 'large', 'medical')] },
            { key: 'cover', name: 'Cover', purpose: 'Escort', col: 0, row: 6, cols: 8, rows: 2,
                slots: [slot(0, 6, 'small', 'escort'), slot(2, 6, 'small', 'escort'), slot(4, 6, 'medium', 'escort')] },
        ],
    },
    {
        key: 'mining_wing', name: 'Mining wing', kind: 'formation',
        elements: [
            { key: 'miners', name: 'Miners', purpose: 'Mining', col: 0, row: 0, cols: 10, rows: 2,
                slots: [slot(0, 0, 'small', 'industrial'), slot(2, 0, 'small', 'industrial'), slot(4, 0, 'medium', 'industrial'), slot(7, 0, 'medium', 'industrial')] },
            { key: 'haul', name: 'Refinery run', purpose: 'Haul', col: 0, row: 3, cols: 10, rows: 2,
                slots: [slot(0, 3, 'large', 'transport_salvage'), slot(4, 3, 'large', 'transport_salvage')] },
            { key: 'escort', name: 'Escort', purpose: 'Escort', col: 0, row: 6, cols: 10, rows: 1,
                slots: [slot(1, 6, 'small', 'escort'), slot(4, 6, 'small', 'escort'), slot(7, 6, 'small', 'escort')] },
        ],
    },
] satisfies readonly DiagramTemplate[]);

/** A shipped template by its key, or null. */
export const diagramTemplateOf = (key: unknown): DiagramTemplate | null =>
    typeof key === 'string' ? DIAGRAM_TEMPLATES.find((t) => t.key === key) ?? null : null;

/** A template as the layout every diagram writer checks (diagrams.ts diagramLayoutProblems). */
export function templateLayout(t: DiagramTemplate): DiagramLayout {
    return {
        elements: t.elements.map(({ key, name, purpose, col, row, cols, rows }) => ({ key, name, purpose, col, row, cols, rows })),
        tiles: t.elements.flatMap((e) => e.slots.map((s) => ({ col: s.col, row: s.row, size: s.size, capability: s.capability, element: e.key }))),
    };
}
