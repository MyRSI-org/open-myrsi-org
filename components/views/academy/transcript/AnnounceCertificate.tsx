import React, { useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import type { AcademyRefusal } from '../../../../lib/academy';
import { refusalText } from '../../../../lib/voiceDock';

/**
 * The member's own Announce it, on a certificate's line of their training record. Drawn only where the reader sent
 * `announcedAt` (the member, who may announce): offered while it is null, off until they press it; one post in the org's
 * About me channel naming the member, the certificate and who issued it. Whether the org has that channel and a bot is the
 * post's business, not the screen's: what happened is said in words on the line (the server's own words), and an announced
 * certificate says Announced with its date. A refusal that means the line is out of date (announced elsewhere, no longer
 * held, or kept as announced when Discord did not confirm) reads the record again, so the line is redrawn from the server
 * with the words kept beside it. Never printed.
 */
type State = { phase: 'idle' } | { phase: 'busy' } | { phase: 'refused'; words: string } | { phase: 'posted'; at: string };

const AGAIN = "That didn't go through. Try again.";

/** Refusals after which Announce it can never act on this line as drawn: the record is read again. */
const STALE_LINE: ReadonlySet<string> = new Set<AcademyRefusal>(['CERT_ANNOUNCED', 'CERT_NOT_HELD', 'ANNOUNCE_UNCONFIRMED']);

export default function AnnounceCertificate({ certificationId, name, announcedAt, onAnnounced }: {
    certificationId: number;
    name: string;
    announcedAt: string | null;
    onAnnounced?: () => void;
}) {
    const { rpcAction } = useData();
    const fmt = useFormatDate();
    const [state, setState] = useState<State>({ phase: 'idle' });
    const busyRef = useRef(false);
    const at = announcedAt ?? (state.phase === 'posted' ? state.at : null);
    // The live region is mounted before it has words (empty and visually hidden), so a refusal's words are announced when they
    // land; a region mounted with its words is often not read out.
    const refused = state.phase === 'refused' ? state.words : '';
    const words = (
        <span role="status" data-print-hide="" data-testid="training-record-announce-words"
            className={refused ? 'basis-full text-[12px] leading-snug text-warn wrap-break-word md:text-right' : 'sr-only'}>
            {refused}
        </span>
    );
    if (at) {
        return (
            <>
                <span className="font-mono text-[11px] text-mute max-md:basis-full" data-print-hide="" data-testid="training-record-announced">
                    {`Announced ${fmt.date(at)}`}
                </span>
                {words}
            </>
        );
    }
    const busy = state.phase === 'busy';
    const announce = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setState({ phase: 'busy' });
        try {
            const res: unknown = await rpcAction('academy:announce_certificate', { certificationId });
            const stamped = res && typeof res === 'object' && typeof (res as { announcedAt?: unknown }).announcedAt === 'string'
                ? (res as { announcedAt: string }).announcedAt : new Date().toISOString();
            setState({ phase: 'posted', at: stamped });
            onAnnounced?.();
        } catch (err) {
            // The server's words, never the request's reference apiService appends for a report (an id is not words).
            setState({ phase: 'refused', words: refusalText(err, AGAIN) });
            const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
            if (typeof code === 'string' && STALE_LINE.has(code)) onAnnounced?.();
        } finally {
            busyRef.current = false;
        }
    };
    // Two items of the certificate's line (a wrapping row): the control at its end (on a phone a row of its own, so every
    // line puts it in the same place whatever its name and issuer wrap to), and the words on a row of their own.
    return (
        <>
            <button type="button" onClick={() => { void announce(); }} aria-busy={busy} aria-label={`Announce ${name}`}
                data-print-hide="" data-testid="training-record-announce"
                className="inline-flex min-h-8 items-center font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] text-accent hover:text-accent-hover max-md:min-h-11 max-md:basis-full focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                {busy ? 'Announcing' : 'Announce it'}
            </button>
            {words}
        </>
    );
}
