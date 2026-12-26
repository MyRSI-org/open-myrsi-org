import React from 'react';
import { MemberChip, MonoLabel, SignedLine } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import type { OnboardingSponsorWord } from '../../../../types';
import { peopleOpsAct } from '../peopleOpsClient';
import { SPONSOR_WORD_LIMIT } from './onboardingModel';

/**
 * A short recommendation the track's own sponsor writes for the review, read signed (their MemberChip, the day it was last
 * written) by whoever gives the verdict before Confirm, Extend or Part ways. The server sends it only to those readers and
 * the sponsor; the member never reads it.
 */
export function SponsorWordRead({ word, sponsorUserId, prefs }: { word: OnboardingSponsorWord | null; sponsorUserId: number; prefs?: FormatPrefs }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0" data-testid="sponsor-word">
            {/* Dim on purpose: a sub-head inside the card (the card-header rule). */}
            <MonoLabel as="h4" size="xs" tone="dim">Sponsor&apos;s word</MonoLabel>
            {word ? (
                <figure className="m-0 flex flex-col gap-1 rounded-[10px] border border-line bg-well px-3.5 py-3">
                    <blockquote className="m-0 font-serif italic text-[14px] leading-[1.5] text-ink whitespace-pre-line break-words">{word.text}</blockquote>
                    <figcaption>
                        <SignedLine verb="Signed by" name={<MemberChip userId={sponsorUserId} density="inline" shift={null} />} when={formatUserDate(word.at, prefs)} className="text-[12.5px]" />
                    </figcaption>
                </figure>
            ) : (
                <p className="text-[12.5px] text-mute" data-testid="sponsor-word-none">No word from their sponsor yet.</p>
            )}
        </div>
    );
}

/** The sponsor's own editor: saves as they type (the kit's AutoField); an empty word clears it. */
export function SponsorWordEditor({ trackId, word, onReload }: { trackId: string; word: OnboardingSponsorWord | null; onReload?: () => void }) {
    return (
        <div data-testid="sponsor-word-editor" className="min-w-0">
            <AutoField
                kind="area"
                label="Your word for their review"
                hint="For whoever reviews their onboarding. They do not see it."
                record={trackId}
                value={word?.text ?? ''}
                maxLength={SPONSOR_WORD_LIMIT}
                rows={3}
                onReload={onReload}
                send={(text) => peopleOpsAct('hr:write_sponsor_word', { trackId, text })}
            />
        </div>
    );
}
