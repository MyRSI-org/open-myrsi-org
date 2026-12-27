import React, { useEffect, useState } from 'react';
import { ActionButton, Field, Select, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { wordsOf } from '../peopleOpsClient';

/** Said once a case is given (hr:reassign_case). */
export const CASE_GIVEN_WORDS = 'Case assigned.';

export interface GiveCaseProps {
    /** The viewer: never on the list (giving a case to oneself is a take, which needs full access). */
    selfId: number | null;
    /** Who may own a case (hr:get_eligible_officers, scope officer); throws when it could not be read. */
    readOfficers: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
    /** hr:reassign_case to this member; its refusal words are shown here. */
    give: (toUserId: number) => Promise<unknown>;
    onDone: () => void;
    onCancel: () => void;
    testId?: string;
}

/**
 * Give an unowned case to a caseworker: an unowned Restricted case cannot be taken by anyone short of full access, so a
 * manager gives it. The officer list less the viewer; the server judges the rest (a member who does casework and is free of
 * the case) and its refusal is said in its words.
 */
export default function GiveCase({ selfId, readOfficers, give, onDone, onCancel, testId = 'case-give' }: GiveCaseProps) {
    const [people, setPeople] = useState<ReadonlyArray<{ id: number; name: string }> | null>(null);
    const [failed, setFailed] = useState(false);
    const [choice, setChoice] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        readOfficers().then(
            (rows) => { if (live) setPeople(rows.filter((r) => r.id !== selfId)); },
            () => { if (live) setFailed(true); },
        );
        return () => { live = false; };
    }, [readOfficers, selfId]);

    const submit = async () => {
        const to = Number(choice);
        if (!Number.isSafeInteger(to) || to <= 0) return;
        setBusy(true);
        setRefusal(null);
        try {
            await give(to);
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "Case not assigned. Try again."));
            setBusy(false);
        }
    };

    return (
        <div className="flex flex-col gap-2" data-testid={testId}>
            <div className="flex flex-wrap items-end gap-2">
                {failed ? (
                    <p role="alert" className="text-[12.5px] text-risk">Couldn&apos;t load caseworkers. Try again.</p>
                ) : people === null ? (
                    <SkeletonRows rows={1} bar="h-9 rounded-[8px]" label="Loading caseworkers" delay={SKELETON_DELAY_MS} className="w-56 max-w-full" />
                ) : people.length === 0 ? (
                    <p className="text-[12.5px] text-mute">No other caseworkers.</p>
                ) : (
                    <>
                        <Field label="Assign to">
                            <Select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={busy} data-testid={`${testId}-to`}>
                                <option value="">Select owner</option>
                                {people.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                            </Select>
                        </Field>
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy} disabled={busy || !choice}
                            onClick={() => { void submit(); }} data-testid={`${testId}-save`}>
                            Give
                        </ActionButton>
                    </>
                )}
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={onCancel}>Cancel</ActionButton>
            </div>
            {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid={`${testId}-refusal`}>{refusal}</p>}
        </div>
    );
}
