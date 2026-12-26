// What the help panel shows THIS viewer on THIS screen. Pure.
//
//   - The screen's answers the viewer can start (the hub's rule, lib/help/hubModel.ts), the platform's answer first.
//   - Each job on the screen behind a permission the viewer does not hold: the permission in words (the answer's who-can)
//     and, for a member, who holds it. Never for an admin or a clearance permission: those jobs are left to the hub's folded
//     line, unnamed here.
//   - A Client (by the system Client ROLE ID) reads only the Client topics: never a member job behind a permission, and never
//     a name (no holders read is asked for).

import { HELP_ANSWERS, type HelpAnswer } from './answers.js';
import { answersForViewer, type HubViewer } from './hubModel.js';
import { isHolderNameable } from '../accessAsks.js';

/** A permission the panel never names: the console's (admin:*) and every clearance one. */
export const isUnnamedPermission = (permission: string): boolean =>
    permission.startsWith('admin:') || permission.includes('clearance');

export interface PanelLocked {
    readonly answer: HelpAnswer;
    readonly permission: string;
    /** The permission in words (the answer's who-can), never its code. */
    readonly words: string;
    /** Whether the panel asks who holds it. */
    readonly named: boolean;
}

export interface PanelAnswers {
    readonly mine: readonly HelpAnswer[];
    readonly locked: readonly PanelLocked[];
    /** The names one `permission_holders` read asks about (empty for a Client). */
    readonly holderNames: readonly string[];
}

export function panelAnswers(view: string, viewer: HubViewer, answers: readonly HelpAnswer[] = HELP_ANSWERS): PanelAnswers {
    const here = (a: HelpAnswer) => a.screens.includes(view);
    const { mine, theirs } = answersForViewer(viewer, answers);
    // A Client reads only the Client topics (11-22), as the hub does: a member job is never offered to them as a permission to
    // ask for, because the Client set is locked to its defaults.
    const lacked = viewer.isClient
        ? answers.filter((a) => here(a) && a.audience !== 'member' && a.permission !== null && (a.module === null || viewer.moduleOn(a.module)) && !viewer.hasPermission(a.permission))
        : theirs.filter(here);
    const locked: PanelLocked[] = [];
    for (const a of lacked) {
        if (a.permission === null || a.ifYouCant === null || isUnnamedPermission(a.permission)) continue;
        locked.push({ answer: a, permission: a.permission, words: a.ifYouCant, named: !viewer.isClient && isHolderNameable(a.permission) });
    }
    const holderNames = [...new Set(locked.filter((l) => l.named).map((l) => l.permission))];
    return { mine: mine.filter(here), locked, holderNames };
}
