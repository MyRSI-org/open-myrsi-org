import React, { useId, useState } from 'react';
import type { User } from '../../../../../types';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { removalRecommendedWords } from '../../../../../lib/justice';
import { toChipData } from '../../../../../lib/memberChip';
import { ActionButton, Chip, MemberAvatar, MonoLabel, TextArea } from '../../../../shared/ui';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import type { ConsoleReadState } from '../shell/useConsoleRead';
import type { OwedRemovalList, OwedRemovalRow } from './owedRemovalsModel';
import { agoWords } from './peopleModel';
import { refusalWords } from './refusal';

/**
 * The Bans page's owed "Removal recommended" rows: every removal from the org a People Ops finding or a court judgment
 * recommended, read from the ONE tracker (`owed_removals`, admin:user:ban). Removal is never carried out by either
 * source; it is owed to this desk, which answers each row one of two ways: Ban (a permanent ban carrying the row's
 * `sanctionId`, so placing it answers the row) or Refuse with a reason (`personnel:refuse_sanction`, the ONE refuse
 * action). A failed read says so, never an empty list. The page holds the read: a row's Ban opens its own address
 * (`item=removal-<sanctionId>`), resolved in the same rows.
 */
const SOURCE_WORDS: Readonly<Record<string, string>> = Object.freeze({ hr_case: 'Recommended by a People Ops finding', judgment: 'Recommended by a court judgment' });
/**
 * Where the row came from. A judgment's row names it ("Removal recommended by judgment 2026-04") where the server sent
 * its reference, which it does only for a reader of that case (a closed hearing is never named outside it).
 */
const sourceWords = (row: OwedRemovalRow): string =>
    (row.source === 'judgment' && row.judgmentRef ? removalRecommendedWords(row.judgmentRef) : SOURCE_WORDS[row.source] ?? 'Recommended');
const REASON_MAX = 500;

export default function OwedRemovals({ read, retry, now, person, onBan, onAnswered }: {
    /** The page's `owed_removals` read (landOwed), re-read after every act. */
    read: ConsoleReadState<OwedRemovalList>;
    retry: () => Promise<void>;
    now: number;
    person: (id: number) => User | null;
    /** Ban: the page opens the row's address, its panel on the member carrying the row (a permanent ban). */
    onBan: (row: OwedRemovalRow) => void;
    onAnswered: () => void;
}) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const id = useId();
    const [refusing, setRefusing] = useState<{ sanctionId: string; text: string; missing: boolean } | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [failed, setFailed] = useState<{ sanctionId: string; words: string } | null>(null);

    if (read.status === 'loading') return null;
    if (read.status === 'error') {
        return (
            <section aria-label="Removal recommended" data-testid="owed-removals">
                <MonoLabel as="h2" size="xs" tone="warn" weight="bold">Removal recommended</MonoLabel>
                <ConsoleUnavailable onRetry={retry} compact />
            </section>
        );
    }
    const { rows, cut } = read.data;
    if (rows.length === 0) return null;

    const refuse = async (row: OwedRemovalRow) => {
        const reason = refusing?.sanctionId === row.sanctionId ? refusing.text.trim() : '';
        if (!reason) { setRefusing({ sanctionId: row.sanctionId, text: '', missing: true }); return; }
        setBusy(row.sanctionId);
        setFailed(null);
        try {
            await rpcAction('personnel:refuse_sanction', { sanctionId: row.sanctionId, reason });
            addToast('Removal refused', null, '', { variant: 'success', description: 'The reason is on the record.' });
            setRefusing(null);
            onAnswered();
        } catch (e) {
            setFailed({ sanctionId: row.sanctionId, words: refusalWords(e, 'Nothing changed. Try again.') });
            onAnswered();
        } finally {
            setBusy(null);
        }
    };

    return (
        <section aria-labelledby={`${id}-head`} className="flex flex-col gap-2.5" data-testid="owed-removals">
            <MonoLabel as="h2" id={`${id}-head`} size="xs" tone="warn" weight="bold">{`Removal recommended · ${rows.length}`}</MonoLabel>
            {cut && <p role="status" className="text-[12.5px] text-warn">The newest 100 are shown; older ones are not.</p>}
            <ul className="flex flex-col gap-2.5">
                {rows.map((row) => {
                    const who = person(row.targetUserId);
                    const name = who?.name ?? 'Former member';
                    const open = refusing?.sanctionId === row.sanctionId;
                    return (
                        <li key={row.sanctionId} className="rounded-[13px] border border-warn/35 bg-panel" data-removal={row.sanctionId} data-source={row.source}>
                            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                                {who ? <MemberAvatar person={toChipData(who)} size={32} /> : <span aria-hidden="true" className="size-8 shrink-0 rounded-full bg-well" />}
                                <div className="min-w-0 flex-1">
                                    <p className="flex flex-wrap items-center gap-2">
                                        <span className="text-[14px] font-semibold text-ink">{name}</span>
                                        <Chip size="sm" tone="warn">Removal recommended</Chip>
                                    </p>
                                    <p className="mt-0.5 font-mono text-[11px] text-faint">{[sourceWords(row), agoWords(row.createdAt, now)].filter(Boolean).join(' · ')}</p>
                                </div>
                                <span className="flex flex-wrap gap-2">
                                    {who && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" onClick={() => onBan(row)} aria-label={`Ban ${name}`}>Ban</ActionButton>}
                                    {!open && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setRefusing({ sanctionId: row.sanctionId, text: '', missing: false })} aria-label={`Refuse the removal of ${name}`}>Refuse</ActionButton>}
                                </span>
                            </div>
                            {open && (
                                <div className="flex flex-col gap-2 border-t border-line-2 px-4 py-3">
                                    <label htmlFor={`${id}-${row.sanctionId}`}><MonoLabel size="xs" tone="faint">Why you refuse it · kept on the record</MonoLabel></label>
                                    <TextArea
                                        id={`${id}-${row.sanctionId}`}
                                        rows={2}
                                        maxLength={REASON_MAX}
                                        value={refusing?.text ?? ''}
                                        aria-invalid={refusing?.missing || undefined}
                                        onChange={(e) => setRefusing({ sanctionId: row.sanctionId, text: e.target.value, missing: false })}
                                    />
                                    {refusing?.missing && <p role="alert" className="text-[12px] text-risk">Give the reason first.</p>}
                                    <span className="flex flex-wrap gap-2">
                                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === row.sanctionId} onClick={() => { void refuse(row); }}>Refuse the removal</ActionButton>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setRefusing(null)}>Cancel</ActionButton>
                                    </span>
                                </div>
                            )}
                            {failed?.sanctionId === row.sanctionId && <p role="alert" className="border-t border-line-2 px-4 py-2.5 text-[12.5px] text-risk">{failed.words}</p>}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
