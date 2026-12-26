import React, { useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { AUDIENCE_WORDS } from '../../../../../lib/brandIdentity';
import { sanitizeImageUrl } from '../../../../../lib/imageUrl';
import { refusalText } from '../../../../../lib/voiceDock';
import { ActionButton, Chip, MonoLabel, Panel } from '../../../../shared/ui';
import {
    FIELD_WORDS, MOVE_WORDS, cleanedTagWords, cleanedTagsAlone, moveChangeCount, moveDateWords, moveRowWords, partSavedCodeOf,
    type BrandingFaceRead, type MoveRowRead,
} from './brandModel';

/**
 * The move notice: at the top of Identity while the move from Our face is open. One row per thing the move changed for someone,
 * with the audiences it reached and, where the old value may still be put back, its Undo (`admin:undo_branding_move`); each row
 * names its field first (the board's 120 px column, stacked on a narrow page). Tags the move cleaned are named under the tags
 * row, or in a block of their own when there is none, and counted in the lead. Done (`admin:dismiss_branding_move`) asks once
 * in the console's confirm: it ends every Undo and lets the old pictures go. A refusal is said on its own row, in the server's
 * words; after each act the page re-reads `branding_face` (`reread`).
 */
/** One row of the notice: the field, the words, who saw it, the act, stacked on a narrow page. */
const ROW = 'grid grid-cols-1 items-start gap-x-4 gap-y-2 px-6 py-3 @min-[46rem]:grid-cols-[120px_minmax(0,1fr)_220px_auto] @min-[46rem]:items-center';

function CleanedTags({ move }: { move: NonNullable<BrandingFaceRead['move']> }) {
    return (
        <ul className="flex flex-col gap-0.5 text-[12px] text-mute" data-testid="move-cleaned-tags">
            {move.cleanedTags.map((c) => <li key={c.from}>{cleanedTagWords(c)}</li>)}
        </ul>
    );
}

export default function MoveNotice({ move, reread }: { move: NonNullable<BrandingFaceRead['move']>; reread: () => Promise<void> }) {
    const { undoBrandingMove, dismissBrandingMove } = useConfig();
    const { confirm } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const [refused, setRefused] = useState<Record<string, string>>({});
    const date = moveDateWords(move.movedAt);

    const undo = async (row: MoveRowRead) => {
        setBusy(row.field);
        setRefused((r) => { const next = { ...r }; delete next[row.field]; return next; });
        try {
            await undoBrandingMove(row.field);
            await reread();
        } catch (e) {
            setRefused((r) => ({ ...r, [row.field]: refusalText(e, 'Nothing changed. Try again in a moment.') }));
            // Put back, and only the notice's own row could not be marked: what the page draws is read again.
            if (partSavedCodeOf(e) !== null) void reread();
        } finally {
            setBusy(null);
        }
    };

    const done = async () => {
        const ok = await confirm({ title: MOVE_WORDS.confirmTitle, message: MOVE_WORDS.confirmBody, confirmText: MOVE_WORDS.confirmYes, variant: 'warning' });
        if (!ok) return;
        setBusy('done');
        setRefused((r) => { const next = { ...r }; delete next.done; return next; });
        try {
            await dismissBrandingMove();
            await reread();
        } catch (e) {
            setRefused((r) => ({ ...r, done: refusalText(e, 'Nothing changed. Try again in a moment.') }));
        } finally {
            setBusy(null);
        }
    };

    return (
        <Panel
            as="section"
            tone="accent"
            aria-labelledby="move-notice-title"
            data-testid="move-notice"
            header={(
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <MonoLabel as="h2" id="move-notice-title" size="sm" tone="accent" weight="bold">{MOVE_WORDS.title}</MonoLabel>
                    {date && <span className="font-mono text-[11px] text-faint" data-testid="move-date">{date}</span>}
                    <p className="basis-full text-[13px] leading-[1.55] text-ink-2">{MOVE_WORDS.lead(moveChangeCount(move))}</p>
                </div>
            )}
            padding="rows"
            footer={(
                <div className="flex flex-wrap items-center gap-3">
                    <span className="flex-1 text-[12px] text-mute">{MOVE_WORDS.footer}</span>
                    {refused.done && <span role="alert" className="text-[12px] text-risk" data-testid="move-done-refused">{refused.done}</span>}
                    <ActionButton variant="primary" size="sm" loading={busy === 'done'} disabled={busy !== null} onClick={() => { void done(); }} className="max-md:min-h-11" data-testid="move-done">
                        {MOVE_WORDS.done}
                    </ActionButton>
                </div>
            )}
        >
            <ul className="flex flex-col divide-y divide-line-2">
                {move.rows.map((row) => {
                    const said = moveRowWords(row);
                    const picture = (row.field === 'logo' || row.field === 'banner') && typeof row.old === 'string' ? sanitizeImageUrl(row.old) : null;
                    return (
                        <li key={row.field} className={ROW} data-move-row={row.field} data-kind={row.kind}>
                            <span className="text-[13px] font-semibold text-ink" data-testid="move-row-field">{FIELD_WORDS[row.field]}</span>
                            <div className="flex min-w-0 items-start gap-3">
                                {picture && (
                                    <img src={picture} alt={row.field === 'logo' ? MOVE_WORDS.oldLogo : MOVE_WORDS.oldBanner} className={row.field === 'logo' ? 'size-10 flex-none rounded-md object-cover' : 'h-10 w-20 flex-none rounded-md object-cover'} />
                                )}
                                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                                    <p className="text-[13px] leading-[1.5] text-ink">{said.words}</p>
                                    {row.field === 'tags' && move.cleanedTags.length > 0 && <CleanedTags move={move} />}
                                    {said.note && <p className="text-[12px] leading-[1.5] text-mute" data-testid="move-row-note">{said.note}</p>}
                                    {refused[row.field] && <p role="alert" className="text-[12px] text-risk" data-testid="move-row-refused">{refused[row.field]}</p>}
                                </div>
                            </div>
                            <ul className="flex flex-wrap gap-1" aria-label="Who saw it">
                                {row.audiences.map((a) => <li key={a}><Chip tone="neutral" size="sm">{AUDIENCE_WORDS[a]}</Chip></li>)}
                            </ul>
                            <span className="flex justify-start @min-[46rem]:justify-end">
                                {row.undone ? (
                                    <span className="text-[12.5px] font-medium text-ok" data-testid="move-row-undone">{MOVE_WORDS.putBack}</span>
                                ) : said.button && (
                                    <ActionButton variant="ghost" size="sm" loading={busy === row.field} disabled={busy !== null} onClick={() => { void undo(row); }} className="max-md:min-h-11" data-testid="move-row-undo">
                                        {said.button}
                                    </ActionButton>
                                )}
                            </span>
                        </li>
                    );
                })}
                {cleanedTagsAlone(move) && (
                    // Tags the move cleaned with no tags row to name them under (the card said the same, or there was no card).
                    <li className={ROW} data-move-row="cleaned-tags">
                        <span className="text-[13px] font-semibold text-ink">{FIELD_WORDS.tags}</span>
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <p className="text-[13px] leading-[1.5] text-ink">{MOVE_WORDS.cleanedTags}</p>
                            <CleanedTags move={move} />
                        </div>
                    </li>
                )}
            </ul>
        </Panel>
    );
}
