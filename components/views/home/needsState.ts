/** What a read has said: an answer, nothing yet, or a failure with no answer held. */
export type NeedsState = 'read' | 'reading' | 'failed';

interface NeedsReads {
    /** The inbox has answered. */
    loaded: boolean;
    /** The inbox's first read failed. */
    readFailed: boolean;
    /** The viewer's People Ops read; 'read' for a viewer who has none. */
    peopleNeedsState: NeedsState;
}

/**
 * What Home may say about what needs the viewer. The inbox's word comes first. Once it has answered, what is `held` (the rail's
 * rows, the strip's count) is drawn as it is; nothing held is "nothing needs you" only when People Ops has answered too.
 */
export function needsStateOf({ loaded, readFailed, peopleNeedsState }: NeedsReads, held: number): NeedsState {
    if (!loaded) return readFailed ? 'failed' : 'reading';
    return held > 0 ? 'read' : peopleNeedsState;
}

/**
 * The owed count is a floor, never the whole: the inbox has answered with rows, but People Ops did not answer, so its work is
 * not among them. Home and the Needs-you page draw the count as "N+" then.
 */
export function needsFloorOf({ loaded, peopleNeedsState }: Pick<NeedsReads, 'loaded' | 'peopleNeedsState'>, held: number): boolean {
    return loaded && held > 0 && peopleNeedsState === 'failed';
}
