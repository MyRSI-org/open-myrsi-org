// What a warehouse or armoury line refuses for its size (075), in words. One line holds STOCK_LINE_MAX units at most: a change larger
// than a line is refused before it is sent (the database's integers would refuse it without words), and an add that would take the
// line past it is the database's to refuse (private.stock_line_ceiling, P0001 stock_line_full), whoever adds it.

import { refusedDenial } from '../errors.js';
import { STOCK_LINE_FULL_WORDS, stockChangeProblem } from '../logistics/rules.js';

export function assertStockChange(organizationId: string, delta: number, fields: Record<string, unknown>): void {
    const problem = stockChangeProblem(delta);
    if (problem) throw refusedDenial(problem, { auditEvent: 'logistics.stock.change_refused', httpStatus: 400, clientCode: 'STOCK_CHANGE', fields: { organizationId, ...fields } });
}

export const isLineFull = (error: { code?: string; message?: string } | null | undefined): boolean =>
    error?.code === 'P0001' && error.message === 'stock_line_full';

/** Throws the words when the database refused an add for the line's size; any other error is the caller's to read. */
export function throwIfLineFull(organizationId: string, error: { code?: string; message?: string } | null | undefined, fields: Record<string, unknown>): void {
    if (!isLineFull(error)) return;
    throw refusedDenial(STOCK_LINE_FULL_WORDS, { auditEvent: 'logistics.stock.line_full', httpStatus: 409, clientCode: 'STOCK_LINE_FULL', fields: { organizationId, ...fields } });
}
