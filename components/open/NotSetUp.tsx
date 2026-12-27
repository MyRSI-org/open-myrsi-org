import React from 'react';
import Panel from '../shared/ui/surface/Panel';

/** The database answers but holds no organisation. The setup page does not let it come to this; a row removed by hand would. */
export default function NotSetUp() {
    return (
        <main data-surface="console" className="flex min-h-dvh items-center justify-center bg-ground p-4 text-ink">
            <Panel as="section" aria-labelledby="not-set-up" className="w-full max-w-lg">
                <h1 id="not-set-up" className="m-0 text-[21px] font-semibold text-accent">Server not set up</h1>
                <p className="mt-3 text-[13.5px] leading-relaxed text-ink-2">
                    The database has no org. If you run this server, restart it and reload this page to continue the setup.
                </p>
            </Panel>
        </main>
    );
}
