import React, { createContext, use, useMemo } from 'react';
import type { ConsoleHome } from '../../../../../types';
import { useConsoleRead, type ConsoleRead } from './useConsoleRead';
import { landConsoleHome } from './consoleHomeData';

/**
 * The console's one `console_home` read, shared: Home draws it, the rail reads its badge from it, Member
 * capacity reads its counts. Read once when the console opens and again when `refreshKey` moves (the
 * frame keys it on the bundle slices the realtime events refresh), or when a page asks (`retry`).
 */
const ConsoleHomeContext = createContext<ConsoleRead<ConsoleHome> | null>(null);

export function ConsoleHomeProvider({ refreshKey, children }: { refreshKey: unknown; children: React.ReactNode }) {
    const { read, retry } = useConsoleRead('console_home', landConsoleHome, refreshKey);
    const value = useMemo(() => ({ read, retry }), [read, retry]);
    return <ConsoleHomeContext value={value}>{children}</ConsoleHomeContext>;
}

/** The shared home read; outside a provider (a page mounted alone in a test) it reads nothing. */
export function useConsoleHome(): ConsoleRead<ConsoleHome> {
    const ctx = use(ConsoleHomeContext);
    return ctx ?? EMPTY;
}

const EMPTY: ConsoleRead<ConsoleHome> = { read: { status: 'loading' }, retry: async () => undefined };
