import React, { useCallback, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { WikiText } from '../../wiki/reader/WikiText';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { DebriefPanel, QuietLine } from './debriefParts';
import { DEBRIEF_COPY, debriefTiles, seatLogStateOf, whatHappenedText, type DebriefAbilities } from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';
import { OrderTextEditor } from '../plan/inPlace';
import { inServerWords, useClosedTextPaint } from '../plan/inPlaceWrite';
import Fact from '../../../shared/ui/surface/Fact';

/**
 * "What happened · written from the log". The paragraph is the stored summary — the deterministic pre-write the close put there, or the staff's own words — and, while none is stored,
 * the facts' own paragraph; a machine paragraph whose seats the log cannot vouch for keeps to the run time and the phases (debriefModel `whatHappenedText`). Under it the plain-digit
 * facts from the seat log: an unreadable log says so and draws no figure; one closed before v16 draws the glyph, never a zero. The staff edit it in place before the lock, and it
 * saves as it is typed; the org's Gemini key, when it has one, can draft it into the box. The stored words draw the server's segments for this reader (each link the Wiki's chip), and
 * `[[` in the editor opens the Wiki's picker.
 */
export default function WhatHappened({ operation, abilities }: { operation: HydratedOperation; abilities: DebriefAbilities }) {
    const { saveDebrief } = useOperations();
    const { rpcAction } = useData();
    const { aiConfig } = useConfig();
    const { addToast } = useNotification();
    const [editing, setEditing] = useState(false);
    const [drafting, setDrafting] = useState(false);
    // The paragraph as saved shows once the box closes, until the read brings it.
    const closed = useClosedTextPaint<'aar'>();
    const stored = closed.shown('aar', operation.aarSummary);

    const text = stored.painted ? (stored.text ?? '').trim() || whatHappenedText({ ...operation, aarSummary: '' }) : whatHappenedText(operation);
    // The stored words carry links; the facts' own paragraph never does.
    const links = !stored.painted && text !== '' && text === (operation.aarSummary ?? '').trim() ? operation.textLinks?.aarSummary : undefined;
    const lessons = (operation.aarLessonsLearned ?? '').trim();
    const state = seatLogStateOf(operation);
    const tiles = debriefTiles(operation);
    const canEdit = abilities.editDebrief;
    // One write per pause; the detail is read again after each.
    const send = inServerWords(async (summary: string) => {
        await saveDebrief(operation.id, summary);
        announceDetailChanged(operation.id);
    });
    const done = useCallback((saved: string) => {
        closed.close('aar', saved, operation.aarSummary);
        setEditing(false);
    }, [closed, operation.aarSummary]);

    // The draft comes into the box held: it is sent only by Done, and Undo the draft puts the box's own words back.
    const draftWithAi = async (bring: (text: string) => void) => {
        if (drafting) return;
        setDrafting(true);
        try {
            const result = await rpcAction('operation:generate_aar_summary', { operationId: operation.id }) as { summary?: unknown } | null;
            if (typeof result?.summary === 'string' && result.summary.trim()) bring(result.summary.trim().slice(0, OPERATION_TEXT_LIMITS.debrief));
        } catch (err) {
            const words = refusalWords(err);
            addToast("Couldn't draft it", null, '', {
                variant: 'error',
                description: /AAR_COOLDOWN_ACTIVE/.test(words) ? 'A draft can be made once every three hours.' : words,
            });
        } finally {
            setDrafting(false);
        }
    };

    return (
        <DebriefPanel
            title="What happened · written from the log"
            tone="accent"
            data-testid="debrief-what-happened"
            aside={canEdit && !editing ? (
                // Pass 1k's quiet mono note at the card's right ("EDITABLE"), as the control that opens it.
                <button
                    type="button"
                    onClick={() => setEditing(true)}
                    aria-label="Edit what happened"
                    className="-my-2 rounded-md px-1.5 py-2 font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint hover:text-ink motion-safe:transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                >
                    Edit
                </button>
            ) : null}
        >
            {editing ? (
                <OrderTextEditor
                    record={`${operation.id}:aar`}
                    label="What happened"
                    value={text}
                    maxLength={OPERATION_TEXT_LIMITS.debrief}
                    links
                    rows={5}
                    className="text-[14px] leading-[1.6]"
                    send={send}
                    onDone={done}
                    tools={aiConfig?.enabled === true ? (bring) => (
                        <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-wand-magic-sparkles" />} loading={drafting} onClick={() => { void draftWithAi(bring); }}>
                            Draft with AI
                        </ActionButton>
                    ) : undefined}
                />
            ) : text ? (
                <p className="text-[16px] leading-[1.6] text-ink whitespace-pre-wrap text-pretty break-words" data-testid="debrief-what-happened-text"><WikiText text={text} segments={links} unavailable={operation.textLinksUnavailable} /></p>
            ) : (
                <QuietLine>{DEBRIEF_COPY.nothingWritten}</QuietLine>
            )}

            {lessons && !editing && (
                <div className="mt-4 border-t border-line-2 pt-3">
                    <p className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">Lessons learned</p>
                    <p className="mt-1.5 text-[13px] leading-[1.55] text-ink-2 whitespace-pre-wrap break-words">{lessons}</p>
                </div>
            )}

            {state === 'reading' ? (
                <div className="mt-[18px] grid grid-cols-2 gap-2.5 @min-[36rem]:grid-cols-4" aria-busy="true">
                    <span className="sr-only">{DEBRIEF_COPY.reading}</span>
                    {['run', 'seated', 'never', 'phases'].map((k) => (
                        <div key={k} aria-hidden="true" className="relative h-[62px] overflow-hidden rounded-[9px] border border-line bg-ground">
                            <span className="absolute inset-y-0 left-0 w-1/3 bg-linear-to-r from-transparent via-well to-transparent motion-safe:animate-sweep" />
                        </div>
                    ))}
                </div>
            ) : tiles ? (
                <div className="mt-[18px] grid grid-cols-2 gap-2.5 @min-[36rem]:grid-cols-4" data-testid="debrief-facts">
                    {tiles.map((t) => <Fact key={t.key} layout="stat" size="md" frame="quiet" label={t.label}>{t.value}</Fact>)}
                </div>
            ) : (
                <QuietLine icon="fa-circle-exclamation" className="mt-4">{DEBRIEF_COPY.factsUnavailable}</QuietLine>
            )}
            {state === 'not_logged' && <QuietLine icon="fa-clock-rotate-left" className="mt-3">{DEBRIEF_COPY.seatsNotLogged}</QuietLine>}
        </DebriefPanel>
    );
}
