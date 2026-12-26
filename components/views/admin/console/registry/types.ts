import type { ComponentType } from 'react';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';

/**
 * The registry entry shape.
 *
 * Every console page id (lib/adminConsole/pages.ts) maps to ONE component, in registry/index.ts. The
 * component receives the page it is mounted as and the one thing the address names on it (`item`:
 * `?view=admin&page=structure.units&item=12` → `item === '12'`, or null for the page's list). It draws its
 * own `ConsolePage` (shell/ConsolePage.tsx) and moves with `useConsoleAddress()`.
 *
 * A slice that rebuilds an area replaces that area's file (registry/<area>.tsx) — exporting the same
 * component names — and nothing else here. The frame has already checked the viewer may open the page;
 * a page still gates each of its controls on its own permission (hide, never grey).
 */
export interface ConsolePageRenderProps {
    page: ConsolePageId;
    item: string | null;
}

export type ConsolePageComponent = ComponentType<ConsolePageRenderProps>;
