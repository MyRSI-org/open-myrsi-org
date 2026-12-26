// The `[[` door in a plain text box (an operation's order and its debrief): where the caret's trigger starts and what a
// picked row writes there. Pure: no I/O, no React, nothing from the server tree (tests/clientProgramBoundary).
import { textTokenOf } from '../../../../lib/wiki/textTokens';
import { PICKER_Q_MAX, type PickerRow } from './wikiLinkPickerModel';

export interface TextLinkTrigger {
    /** Where the `[[` starts in the text. */
    start: number;
    /** The words typed after it, up to the caret. */
    query: string;
}

/**
 * The `[[` the caret sits after, and the words typed since: the picker's trigger in a text box. None when the words
 * hold a bracket or a line break or run past the picker's words, nor inside a link already closed (the caret before
 * its `]]` with no other `[[` or line break between), so editing a token's words never opens it.
 */
export function textLinkTrigger(text: string, caret: number): TextLinkTrigger | null {
    if (caret < 2 || caret > text.length) return null;
    const before = text.slice(0, caret);
    const start = before.lastIndexOf('[[');
    if (start < 0) return null;
    const query = before.slice(start + 2);
    if (/[[\]\r\n]/.test(query) || Array.from(query).length > PICKER_Q_MAX) return null;
    const after = text.slice(caret);
    const close = after.indexOf(']]');
    if (close >= 0 && !/\[\[|[\r\n]/.test(after.slice(0, close))) return null;
    return { start, query };
}

/**
 * The text once a row is picked: the trigger and its words replaced by the row's token (a target `[[kind:id|title]]`
 * with no nid, the server gives one; Create a red link `[[page|words]]`), then a space unless one follows, the caret
 * after both. The same node the Wiki's editor inserts for that row (wikiLinkPickerModel `linkAttrsFor`).
 */
export function insertTextLink(text: string, trigger: TextLinkTrigger, row: PickerRow): { text: string; caret: number } {
    const token = row.type === 'create' ? textTokenOf({ kind: 'page', label: row.label }) : textTokenOf({ kind: row.kind, id: row.id, label: row.title });
    const end = trigger.start + 2 + trigger.query.length;
    const rest = text.slice(end);
    const gap = /^\s/.test(rest) ? '' : ' ';
    return { text: `${text.slice(0, trigger.start)}${token}${gap}${rest}`, caret: trigger.start + token.length + 1 };
}
