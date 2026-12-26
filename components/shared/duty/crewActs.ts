import { useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useShellFlags } from '../../../contexts/useShellFlags';
import { useNotification } from '../../../contexts/NotificationContext';
import type { DutyActTaken } from '../../../contexts/SessionContext';
import type { DutyElementWire, DutySeat } from '../../../types';
import { refusalWords } from '../ui/surface/refusalWords';

/*
 * The member's own crew acts and the crew's words, one implementation for every place that draws a crew: the header's shift
 * panel (components/layout/Header.tsx), Dispatch's Crews tab (components/views/operations/dispatch/ CrewsTab.tsx) and
 * Personnel's Your crew (components/views/personnel/duty/YourCrewCard.tsx). The verbs are SessionContext's `formCrew`,
 * `joinCrew`, `leaveCrew`, `setCrewShip`, `setCrewSeat`, each on the caller's OWN live shift.
 */

/** The hull as the board projected it, for CrewCard: absent draws no part, null is No hull, a hidden hull is "A hull". */
export const crewHullWords = (hull: DutyElementWire['hull']): string | null | undefined =>
    hull === undefined ? undefined : hull === null ? null : (hull.hull?.name ?? hull.hull?.ship?.name ?? 'A hull');

/** A member's seat and lead in words (10b, 2c): "Lead · Pilot", "Lead", "Pilot", "Crew". */
export const seatWords = (seat: 'pilot' | 'crew', lead: boolean): string =>
    (lead ? (seat === 'pilot' ? 'Lead · Pilot' : 'Lead') : seat === 'pilot' ? 'Pilot' : 'Crew');

/** The member's own crew acts, held to the board's read. */
export interface CrewActs {
    /** A duty press or a crew act is out: the controls hold still. */
    busy: boolean;
    /** Resolves true when the crew formed (the board behind it landed). */
    form: (callsign: string) => Promise<boolean>;
    join: (elementId: string) => void;
    leave: () => void;
    /** The ship they fly (null takes it off) and their own seat: null once the board behind it landed, else the refusal's words. */
    setShip: (userShipId: number | null) => Promise<string | null>;
    setSeat: (seat: DutySeat) => Promise<string | null>;
}

/**
 * The own crew acts: a crew's acts move everyone's elements, which only the board says, so their controls are held to its
 * read (`taken.board`). A refusal is a toast in the server's words (the ship and the seat say it beside their control); the
 * control stays where it was.
 */
export function useCrewActs(): CrewActs {
    const { formCrew, joinCrew, leaveCrew, setCrewShip, setCrewSeat } = useAuth();
    const { isTogglingDuty } = useShellFlags();
    const { addToast } = useNotification();
    const [out, setOut] = useState(false);
    const settle = async (p: Promise<DutyActTaken>, refused: (e: unknown) => void): Promise<boolean> => {
        setOut(true);
        try {
            await (await p)?.board;
            return true;
        } catch (e: unknown) {
            refused(e);
            return false;
        } finally {
            setOut(false);
        }
    };
    const attempt = (p: Promise<DutyActTaken>): Promise<boolean> => settle(p, (e) => {
        addToast('Duty was not changed', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
    });
    const said = async (p: Promise<DutyActTaken>): Promise<string | null> => {
        let words: string | null = null;
        await settle(p, (e) => { words = refusalWords(e, 'That did not go through. Try again.'); });
        return words;
    };
    return {
        busy: isTogglingDuty === true || out,
        form: (callsign) => attempt(formCrew(callsign)),
        join: (elementId) => { void attempt(joinCrew(elementId)); },
        leave: () => { void attempt(leaveCrew()); },
        setShip: (userShipId) => said(setCrewShip(userShipId)),
        setSeat: (seat) => said(setCrewSeat(seat)),
    };
}
