import React, { useState } from 'react';
import { CREW_CALLSIGN_MAX, CREW_CALLSIGN_TAKEN, callsignTaken, crewCallsignProblem } from '../../../lib/dutyCrew';
import type { FormatPrefs } from '../../../lib/time';
import type { DutyElementWire } from '../../../types';
import { ActionButton, CrewCard, Field, MonoLabel, TextInput } from '../ui';
import { crewHullWords } from './crewActs';
import { CrewSeat, CrewShip } from './CrewShip';

/*
 * The member's own crew branch, one implementation for the two places that offer it: the header's shift panel
 * (components/layout/Header.tsx) and Dispatch's Crews tab (components/views/operations/dispatch/CrewsTab.tsx). Its acts
 * are `useCrewActs` (./crewActs.ts).
 */

export interface CrewBranchProps {
    /** The board's elements, as the server projected them for this viewer. */
    elements: readonly DutyElementWire[];
    /** The element the viewer's shift sits in, and that shift's id (the lead flag sits on a membership). */
    mine: DutyElementWire | null;
    myShiftId: string;
    prefs?: FormatPrefs;
    /** The elements could not be read: said, and nothing offered on a guess. */
    unknown: boolean;
    busy: boolean;
    /** Resolves true when the crew formed; the form folds only then. */
    onForm: (callsign: string) => Promise<boolean>;
    onJoin: (elementId: string) => void;
    onLeave: () => void;
    /** The live crews to join, drawn here (the header); false where the page lists them itself with Join (Dispatch's Crews). */
    listCrews?: boolean;
}

/**
 * "The same tap, plus Form a crew or Join Rescue 1"); the crew branch, in Elements mode and above while the viewer's shift runs. Crewed, it names the crew with Leave, the ship it flies and the viewer's
 * own seat (./CrewShip.tsx); otherwise the ship they fly alone, Form a crew (the callsign, then Go: the ship is set after) and the live crews to join. The callsign is checked as the server checks it
 * (its shape, and no other live crew holding it whatever its case) before it is sent; the server still decides.
 */
export default function CrewBranch({ elements, mine, myShiftId, prefs, unknown, busy, onForm, onJoin, onLeave, listCrews = true }: CrewBranchProps) {
    const [forming, setForming] = useState(false);
    const [draft, setDraft] = useState('');
    const [tried, setTried] = useState(false);

    if (unknown) {
        return <p className="text-[12px] leading-[1.5] text-mute" data-testid="duty-crews-unknown">Crews couldn’t be read.</p>;
    }

    if (mine && mine.kind === 'crew') {
        const lead = mine.members.some((m) => m.shiftId === myShiftId && m.isLead);
        return (
            <div className="flex flex-col gap-2" data-testid="duty-my-crew">
                <MonoLabel as="h3" size="xs" tone="accent" weight="bold">Your crew</MonoLabel>
                <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1" data-capture="classified">
                        <div className="truncate text-[13px] font-semibold text-ink">{mine.callsign}</div>
                        <MonoLabel as="div" size="xs" tone="dim" weight="normal" className="mt-1 tracking-[0.04em]">
                            {lead ? `${mine.members.length} crew · You lead` : `${mine.members.length} crew`}
                        </MonoLabel>
                    </div>
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { if (!busy) onLeave(); }}>Leave</ActionButton>
                </div>
                <CrewShip element={mine} prefs={prefs} canSet />
                <CrewSeat crew={mine} myShiftId={myShiftId} />
            </div>
        );
    }

    const holders = elements.map((e) => ({ id: e.id, kind: e.kind, callsign: e.callsign, stoodDownAt: null }));
    const problem = crewCallsignProblem(draft) ?? (callsignTaken(draft, holders) ? CREW_CALLSIGN_TAKEN : null);
    const crews = listCrews ? elements.filter((e) => e.kind === 'crew' && e.callsign) : [];

    const submit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setTried(true);
        if (busy || problem) return;
        void onForm(draft).then((formed) => {
            if (!formed) return;
            setForming(false);
            setDraft('');
            setTried(false);
        });
    };

    return (
        <div className="flex flex-col gap-3" data-testid="duty-crew-branch">
            {mine && <CrewShip element={mine} prefs={prefs} canSet />}
            {forming ? (
                <form onSubmit={submit} className="flex flex-col gap-2" aria-label="Form a crew" data-testid="duty-form-crew">
                    <Field label="Callsign" id="duty-crew-callsign" error={tried && problem ? problem : undefined}>
                        <div className="flex items-center gap-2">
                            <TextInput value={draft} onChange={(ev) => setDraft(ev.target.value)} autoComplete="off" autoFocus maxLength={CREW_CALLSIGN_MAX} />
                            <ActionButton type="submit" variant="primary" size="sm" className="max-md:min-h-11" loading={busy} disabled={busy}>Go</ActionButton>
                        </div>
                    </Field>
                </form>
            ) : (
                <ActionButton variant="ghost" size="sm" className="w-full max-md:min-h-11" onClick={() => setForming(true)}>Form a crew</ActionButton>
            )}
            {crews.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="bold">Crews on duty</MonoLabel>
                    {/* Each crew in the kit's one shape, Free or Tasked in words, Join beside it. */}
                    <ul className="flex flex-col gap-1.5">
                        {crews.map((c) => (
                            <li key={c.id} className="flex items-center gap-2">
                                <CrewCard
                                    kind="crew"
                                    name={c.callsign}
                                    crewCount={c.members.length}
                                    hull={crewHullWords(c.hull)}
                                    net={c.net?.name ?? null}
                                    state={c.state}
                                    className="flex-1"
                                />
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Join ${c.callsign}`} disabled={busy} onClick={() => { if (!busy) onJoin(c.id); }}>Join</ActionButton>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}
