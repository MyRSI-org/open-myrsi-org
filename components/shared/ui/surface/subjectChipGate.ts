import { createContext } from 'react';

/**
 * Who may follow a SubjectChip, and where it goes. The app leaves this unset: each chip follows the shell's answer (`ChipLinksContext`, chipLinks.ts:
 * `subjectChipLinks`, Intelligence's view gate, never a Client, and `intel:view`) and opens Intelligence on the subject's address. A host with no app around
 * it (the kit preview, a test) sets it so a specimen can show the link and the peek. It is not a security boundary: the address is gated again where it lands,
 * and every read on the server.
 */
export interface SubjectChipGate {
    readonly canOpen: boolean;
    readonly open: (id: string) => void;
}

export const SubjectChipGateContext = createContext<SubjectChipGate | null>(null);

/**
 * Whether a chip links for this viewer: they may open Intelligence (`viewOpens`, the view's gate) AND read a file there
 * (`intel:view`, the permission the dossier is read on: `intel:create` alone opens Intelligence to file, never to read a
 * file), and are never a Client. A link that would land on a refusal is never drawn.
 */
export function subjectChipLinks(ctx: { readonly isClient: boolean; readonly hasPermission: (p: string) => boolean }, viewOpens: boolean): boolean {
    return !ctx.isClient && viewOpens && ctx.hasPermission('intel:view');
}
