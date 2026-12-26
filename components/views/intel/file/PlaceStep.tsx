import React, { useState } from 'react';
import { INTEL_PLACE_TEXT_MAX } from '../../../../lib/intelVocab';
import type { PlatformLocation } from '../../../../types';
import { ActionButton } from '../../../shared/ui';
import CatalogueSearch from '../../logistics/places/CatalogueSearch';
import { samePlace, type FilePlace } from './subjectPick';

const nameOf = (p: NonNullable<FilePlace>): string => ('key' in p ? p.name : p.text);

function PlaceRow({ name, children }: { name: string; children: React.ReactNode }) {
    return (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-well px-3 py-[11px]" data-testid="intel-file-place">
            <i className="fa-solid fa-location-dot text-[12px] text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{name}</span>
            {children}
        </div>
    );
}

/** The catalogue's search, handing on what is typed (null: the box is empty) until a place is picked. */
function PlaceSearch({ onPick, onTyped, onSettled, autoFocus }: { onPick: (p: FilePlace) => void; onTyped: (p: FilePlace) => void; onSettled: () => void; autoFocus?: boolean }) {
    return (
        <CatalogueSearch
            label="Where"
            autoFocus={autoFocus}
            onPick={(loc: PlatformLocation) => onPick({ key: loc.id, name: loc.path ?? loc.name })}
            onQuery={(t) => onTyped(t.trim() ? { text: t.trim().slice(0, INTEL_PLACE_TEXT_MAX) } : null)}
            onTypedName={onSettled}
        />
    );
}

/**
 * Where: the catalogue first. What is typed there is held as the filer's own words until a place is picked, so a form sent
 * before one is picked carries it. Shared by File a report and the field filing sheet.
 */
export default function PlaceStep({ place, onPlace }: { place: FilePlace; onPlace: (p: FilePlace) => void }) {
    const [typing, setTyping] = useState(false);
    if (place && ('key' in place || !typing)) {
        return (
            <PlaceRow name={nameOf(place)}>
                <ActionButton variant="link" size="sm" onClick={() => { onPlace(null); setTyping(false); }}>Change</ActionButton>
            </PlaceRow>
        );
    }
    return (
        <div className="flex flex-col gap-1.5">
            <PlaceSearch
                onPick={(p) => { setTyping(false); onPlace(p); }}
                onTyped={(p) => { setTyping(true); onPlace(p); }}
                onSettled={() => setTyping(false)}
            />
            {place && <p className="px-1 text-[12px] text-mute" data-testid="intel-file-place-typed">Kept as typed unless you pick a place.</p>}
        </div>
    );
}

/** Enter in the search looks, it never saves the record on half-typed words; Ctrl+Enter still saves. */
const holdEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && e.target instanceof HTMLInputElement) e.preventDefault();
};

/**
 * Where, on a record being edited: looking for another place never loses the one it holds. That one stands until another is
 * picked or typed (the box emptied again brings it back), and only Remove it takes it off. A record with none asks as a filing does.
 */
export function RecordPlaceStep({ place, recorded, onPlace }: { place: FilePlace; recorded: FilePlace; onPlace: (p: FilePlace) => void }) {
    // The place Change was pressed on, while another is looked for.
    const [kept, setKept] = useState<FilePlace>(null);
    // Pressing one of its own acts swaps what is drawn: the keyboard goes on to the act that takes its place.
    const [acted, setActed] = useState(false);
    if (!recorded) return <PlaceStep place={place} onPlace={onPlace} />;
    const settle = (p: FilePlace) => { onPlace(p); setKept(null); setActed(true); };
    if (kept) {
        const typed = place !== null && !samePlace(place, kept);
        return (
            <div className="flex flex-col gap-1.5" onKeyDown={holdEnter}>
                <PlaceSearch autoFocus onPick={settle} onTyped={(p) => onPlace(p ?? kept)} onSettled={() => { setKept(null); setActed(true); }} />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 max-sm:pb-1.5 text-[12px] text-mute" data-testid="intel-place-kept">
                    <p className="min-w-0 break-words">{typed ? `Kept as typed unless you pick a place. It replaces ${nameOf(kept)}.` : `${nameOf(kept)} stays unless you pick or type another.`}</p>
                    <ActionButton variant="link" size="sm" onClick={() => settle(kept)}>{typed ? 'Keep the old one' : 'Keep it'}</ActionButton>
                    {!typed && <ActionButton variant="link" size="sm" onClick={() => settle(null)}>Remove it</ActionButton>}
                </div>
            </div>
        );
    }
    if (!place) {
        return (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-well px-3 py-[11px] text-[13px] text-ink" data-testid="intel-place-removed">
                <span className="min-w-0 break-words">{`${nameOf(recorded)} is taken off when you save.`}</span>
                <ActionButton variant="link" size="sm" autoFocus={acted} onClick={() => settle(recorded)}>Keep it</ActionButton>
            </p>
        );
    }
    return (
        <PlaceRow name={nameOf(place)}>
            <ActionButton variant="link" size="sm" autoFocus={acted} onClick={() => setKept(place)}>Change</ActionButton>
        </PlaceRow>
    );
}
