import React from 'react';
import type { HydratedServiceRequest, User } from '../../../../types';
import { MonoLabel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { toChipData } from '../../../../lib/memberChip';

/**
 * The request's responders grouped under their callsign where a crew was tasked ("RESCUE 1 · 3 CREW" over its members),
 * then the rest. From `responderElements` alone, which only a board viewer off the Client ROLE ID is sent
 * (`projectRequestForViewer`): absent, or no crew among them, and nothing is drawn (the crew line above says who).
 */
export default function RespondersByCallsign({ request }: { request: HydratedServiceRequest }) {
    const callsignOf = new Map<number, string>();
    for (const r of request.responderElements ?? []) {
        if (typeof r.callsign === 'string' && r.callsign !== '') callsignOf.set(r.userId, r.callsign);
    }
    if (callsignOf.size === 0) return null;
    const groups = new Map<string, User[]>();
    const rest: User[] = [];
    for (const m of request.assignedMembers) {
        const callsign = callsignOf.get(m.id);
        if (callsign === undefined) {
            rest.push(m);
            continue;
        }
        const list = groups.get(callsign) ?? [];
        list.push(m);
        groups.set(callsign, list);
    }
    if (groups.size === 0) return null;
    const chip = (m: User) => (
        <li key={m.id} className="min-w-0">
            <MemberChip userId={m.id} person={toChipData(m)} density="inline" />
        </li>
    );
    return (
        <div className="mt-3 flex flex-col gap-3" data-testid="responders-by-callsign">
            {[...groups].map(([callsign, members]) => (
                <section key={callsign} aria-label={callsign} data-callsign-group={callsign}>
                    <MonoLabel as="h4" size="xs" tone="accent" data-capture="classified">{`${callsign} · ${members.length} crew`}</MonoLabel>
                    <ul className="mt-1.5 flex flex-col gap-1.5">{members.map(chip)}</ul>
                </section>
            ))}
            {rest.length > 0 && (
                <ul className="flex flex-col gap-1.5 border-t border-line-2 pt-2.5" data-testid="responders-uncrewed">{rest.map(chip)}</ul>
            )}
        </div>
    );
}
