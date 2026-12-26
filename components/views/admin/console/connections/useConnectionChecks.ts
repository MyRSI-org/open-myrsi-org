import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../../../contexts/DataContext';
import { parseRadioStatusRead, parseStarCommsStatusRead } from '../../../../../lib/occupancy';
import type { ListGuildChannelsResult } from '../../../../../types';
import { landChannels, type LiveCheck, type VoiceRead } from './connectionsModel';

/**
 * The live checks a Connections page makes when it opens: the bot's channel list (`discord:list_channels_admin`,
 * past its 60 s cache so a bot the owner connected a minute ago is seen) and the two voice carriers' own answers.
 * Each runs only for a viewer whose page it belongs to — the same permission the action sits on (comms:manage for
 * both voice reads), so nothing here is asked that the server would refuse.
 *
 * `checkedAt` is THIS tab's receipt time of the last round (2f's header), never the server's clock. "Check again"
 * reads both once more. A read that throws, or answers with something that is not the shape, is `error`: the page
 * says "Couldn't read this.", never Healthy and never an empty list.
 */
export interface ConnectionChecks {
    channels: LiveCheck<ListGuildChannelsResult>;
    radio: LiveCheck<VoiceRead>;
    checkedAt: number | null;
    /** A round is out: Check again waits for it (each check is two calls to Discord past its cache). */
    checking: boolean;
    recheck: () => void;
}

const LOADING = { status: 'loading' } as const;

/** Not asked: the Star Comms module is off, and its whole action namespace answers 403 while it is (api/services.ts). */
const STAR_COMMS_NOT_ASKED = { configured: false } as const;

/**
 * `starComms`: ask the Star Comms shard too — only while its module is on (the server refuses every `starcomms:`
 * action otherwise), so a Star Comms that is off is never read as a failed check.
 */
export function useConnectionChecks({ discord, radio, starComms = false }: { discord: boolean; radio: boolean; starComms?: boolean }): ConnectionChecks {
    const { rpcAction } = useData();
    // The checks run when the page opens and on Check again — never because a context handed a new function.
    const rpcRef = useRef(rpcAction);
    useEffect(() => { rpcRef.current = rpcAction; });
    const [channels, setChannels] = useState<LiveCheck<ListGuildChannelsResult>>(LOADING);
    const [voice, setVoice] = useState<LiveCheck<VoiceRead>>(LOADING);
    const [checkedAt, setCheckedAt] = useState<number | null>(null);
    const [round, setRound] = useState(0);

    useEffect(() => {
        if (!discord && !radio) return undefined;
        let cancelled = false;
        void (async () => {
            // A microtask first, so nothing is written in the effect body itself (a StrictMode re-run cancels this one).
            await Promise.resolve();
            if (cancelled) return;
            const jobs: Promise<void>[] = [];
            if (discord) {
                jobs.push((async () => {
                    let next: LiveCheck<ListGuildChannelsResult>;
                    try {
                        const landed = landChannels(await rpcRef.current('discord:list_channels_admin', { forceRefresh: true }));
                        next = landed ? { status: 'ok', data: landed } : { status: 'error' };
                    } catch {
                        next = { status: 'error' };
                    }
                    if (!cancelled) setChannels(next);
                })());
            }
            if (radio) {
                jobs.push((async () => {
                    let next: LiveCheck<VoiceRead>;
                    try {
                        // Both carriers, or no answer: a voice server cannot be said to be missing on one carrier's word.
                        const [lk, sc] = await Promise.all([
                            rpcRef.current('radio:status', {}),
                            starComms ? rpcRef.current('starcomms:status', {}) : Promise.resolve(STAR_COMMS_NOT_ASKED),
                        ]);
                        const livekit = parseRadioStatusRead(lk);
                        const shard = parseStarCommsStatusRead(sc);
                        next = livekit && shard ? { status: 'ok', data: { livekit, starComms: shard } } : { status: 'error' };
                    } catch {
                        next = { status: 'error' };
                    }
                    if (!cancelled) setVoice(next);
                })());
            }
            await Promise.all(jobs);
            if (!cancelled) setCheckedAt(Date.now());
        })();
        return () => { cancelled = true; };
    }, [discord, radio, starComms, round]);

    const recheck = useCallback(() => {
        setChannels(LOADING);
        setVoice(LOADING);
        setRound((n) => n + 1);
    }, []);

    const checking = (discord && channels.status === 'loading') || (radio && voice.status === 'loading');
    return { channels, radio: voice, checkedAt, checking, recheck };
}
