import React, { useEffect } from 'react';
import { useMembers } from '../../../../../contexts/MembersContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import ConsolePage from '../shell/ConsolePage';
import ConsoleRecord from '../shell/ConsoleRecord';
import { useListKept } from '../shell/useListKept';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import ClientRecord from './ClientRecord';
import ClientsRegister from './ClientsRegister';
import { useClientsState } from './clientFacts';
import { idOfItem } from './personItem';

/**
 * People › Clients: the register, and on `item=<id>` the client's record as a record view inside the console: the rail
 * stays, the kit PageBar carries People › Clients › the client, and the record is laid out at the console's width.
 * Opening a client is a history step (the address names them), and Back or the Clients crumb returns to the register,
 * which stays mounted under the record so its search, filter, page and scroll are where they were. A member (not on the
 * system Client ROLE ID) opened at this address goes to their member record.
 */
export default function ClientsPage({ page, item }: ConsolePageRenderProps) {
    const state = useClientsState();
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { allUsers, clientRoleId, rosterState } = useMembers();
    const id = idOfItem(item);
    const person = id === null ? null : allUsers.find((u) => u.id === id) ?? null;
    // Who is a client is the system Client ROLE ID alone.
    const placed = typeof clientRoleId === 'number';
    const isMember = person !== null && placed && person.roleId !== clientRoleId;
    const canMembers = canOpenConsolePage('people.members', ctx);

    useEffect(() => {
        if (!isMember || id === null) return;
        if (canMembers) open('people.members', String(id));
        else setItem(null);
    }, [isMember, canMembers, open, setItem, id]);

    const client = person !== null && placed && !isMember ? person : null;
    // An address naming nobody on a read roster is said on the record's own bar; while the roster reads, the list shows.
    const gone = id !== null && person === null && rosterState === 'loaded';
    // A person on a read roster while the Client role cannot be placed: could not tell, said on the record's bar.
    const untold = person !== null && !placed && rosterState === 'loaded';
    const recordOpen = client !== null || gone || untold;
    const keep = useListKept<HTMLDivElement>(recordOpen);
    const back = () => setItem(null);

    return (
        <div ref={keep} className="min-h-full flex flex-col">
            {client && (
                <ConsoleRecord page={page} name={client.name} nameMemberId={client.id} onBack={back} footnoteVerb="see">
                    <ClientRecord
                        key={client.id}
                        client={client}
                        asPage
                        // The address names the client, so a request's way back lands on this record.
                        requestOrigin={{ label: client.name, memberId: client.id }}
                        onPromoted={(uid) => (canMembers ? open('people.members', String(uid)) : setItem(null))}
                    />
                </ConsoleRecord>
            )}
            {gone && (
                <ConsoleRecord page={page} name="Client" onBack={back} heading footnoteVerb="see">
                    <p role="status" className="text-[13px] text-mute" data-testid="client-gone">That client isn&apos;t on the roster.</p>
                </ConsoleRecord>
            )}
            {untold && (
                <ConsoleRecord page={page} name="Client" onBack={back} heading footnoteVerb="see">
                    <p role="status" className="text-[13px] text-mute" data-testid="client-untold">The Client role could not be read, so this record can&apos;t be opened. Try again shortly.</p>
                </ConsoleRecord>
            )}
            <div hidden={recordOpen} className={recordOpen ? undefined : 'min-h-full flex flex-col'} data-testid="clients-list">
                <ConsolePage
                    page={page}
                    footnoteVerb="see"
                    // The line says what the list is; its size is the page footer's and its order the filter bar's.
                    explainer="Everyone who files requests with the org, and how each one stands."
                >
                    <ClientsRegister state={state} onOpen={(u) => setItem(String(u.id))} selectedId={client?.id ?? null} />
                </ConsolePage>
            </div>
        </div>
    );
}
