import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ActionButton, FilterBar, type BarFacet } from '../../../../shared/ui';
import MemberChip from '../../../../shared/ui/surface/MemberChip';
import Pager from '../../../../shared/ui/surface/Pager';
import { useMemberChipRoster } from '../../../../shared/ui/surface/memberChipRoster';
import { useCursorPages } from '../../../../shared/ui/surface/useCursorPages';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import type { ConsolePageRenderProps } from '../registry/types';
import {
    AUDIT_ACTIONS, AUDIT_AREAS, AUDIT_AREA_WORDS, AUDIT_SIGNER_WORDS, isAuditArea,
    type AuditActor, type AuditArea, type AuditLine,
} from '../../../../../lib/auditLog/vocabulary';
import { formatUserDateTime, type FormatPrefs } from '../../../../../lib/time';
import { readAuditPage } from './auditLogClient';

/**
 * Admin Console › Server › Audit log, on admin:audit:view, the permission its one read sits on. who, what, when ("Jim Halloran purged
 * 1,847 concluded ops older than 365 days · 14 Sep 2026 19:11"). A member signs as their MemberChip; the account owner is "The account
 * owner", never named; MyRSI's operator acting from the portal is "Whoever runs this server". Filters: the area and who signed, both
 * run by the server. "Nothing has been recorded yet." only on a read that succeeded. Read only: the log is append-only, so the page has
 * no control that changes a line.
 */

/** The purge's words are its detail, which the server wrote with its count: the line reads the detail alone. */
const DETAIL_IS_THE_WORDS = 'platform.data.purged';

/** The signer facet's account-owner choice (the read's `actor=owner`). */
const OWNER = 'owner';

function Signer({ actor, onRoster }: { actor: AuditActor; onRoster: (id: number) => boolean }) {
    if (actor.kind !== 'member') return <span className="font-semibold text-ink" data-audit-signer={actor.kind}>{AUDIT_SIGNER_WORDS[actor.kind]}</span>;
    // An id the roster this viewer holds does not carry (gone, a client now, or past the roster's window): never the id.
    if (!onRoster(actor.memberId)) return <span className="font-semibold text-ink-2" data-audit-signer="member">A member</span>;
    return <MemberChip userId={actor.memberId} density="inline" />;
}

function LineRow({ line, prefs, onRoster }: { line: AuditLine; prefs: FormatPrefs; onRoster: (id: number) => boolean }) {
    const purge = line.action === DETAIL_IS_THE_WORDS && line.detail !== null;
    const words = purge ? line.detail : AUDIT_ACTIONS[line.action];
    const memberTarget = line.target?.kind === 'member' && /^[1-9]\d{0,9}$/.test(line.target.id) ? Number(line.target.id) : null;
    return (
        <li className="flex flex-col gap-1.5 px-4 py-3 md:flex-row md:items-baseline md:gap-4" data-audit-line={line.id}>
            <p className="m-0 min-w-0 flex-1 text-[12.5px] leading-[1.5] text-ink-2">
                <Signer actor={line.actor} onRoster={onRoster} />
                {' '}
                <span data-audit-words="">{words}</span>
                {memberTarget !== null && onRoster(memberTarget) && (
                    <>{' '}<MemberChip userId={memberTarget} density="inline" /></>
                )}
                {!purge && line.detail !== null && <span className="text-mute" data-audit-detail="">{` · ${line.detail}`}</span>}
            </p>
            <p className="m-0 flex shrink-0 items-baseline gap-2 font-mono text-[10.5px] uppercase leading-[1.3] tracking-[0.04em] text-mute">
                <span>{AUDIT_AREA_WORDS[line.area]}</span>
                <span aria-hidden="true">·</span>
                <time dateTime={line.at}>{formatUserDateTime(line.at, prefs)}</time>
            </p>
        </li>
    );
}

export default function AuditLogPage({ page }: ConsolePageRenderProps) {
    const roster = useMemberChipRoster();
    const prefs = roster.prefs;
    const [area, setArea] = useState<AuditArea | null>(null);
    const [signer, setSigner] = useState<string | null>(null);
    const filterKey = `${area ?? ''}|${signer ?? ''}`;
    const load = useCallback((cursor: string | null) => readAuditPage(cursor, { area, signer }), [area, signer]);
    const paged = useCursorPages(load, filterKey);
    const headRef = useRef<HTMLHeadingElement>(null);
    const onRoster = useCallback((id: number) => roster.byId.has(id), [roster.byId]);
    const filtered = area !== null || signer !== null;

    // Who signed: the account owner, then the org's members by name (the roster this viewer holds; a find field past 12).
    const signerOptions = useMemo(() => {
        const members = [...roster.byId.values()]
            .filter((u) => typeof u.name === 'string' && u.name.trim() !== '')
            .sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }))
            .map((u) => ({ value: String(u.id), label: u.name }));
        return [{ value: OWNER, label: AUDIT_SIGNER_WORDS.account_owner }, ...members];
    }, [roster.byId]);

    const facets: BarFacet[] = [
        {
            key: 'area', name: 'Area', icon: 'fa-layer-group', value: area,
            options: AUDIT_AREAS.map((a) => ({ value: a, label: AUDIT_AREA_WORDS[a] })),
            onChange: (v) => setArea(isAuditArea(v) ? v : null),
        },
        {
            key: 'signer', name: 'Signed by', icon: 'fa-signature', anyLabel: 'Anyone', value: signer,
            options: signerOptions,
            onChange: (v) => setSigner(v === null ? null : String(v)),
        },
    ];

    let body: React.ReactNode;
    if (paged.status === 'error' && paged.rows.length === 0) body = <ConsoleUnavailable onRetry={paged.retry} />;
    else if (paged.status === 'loading' && paged.rows.length === 0) body = <ConsoleSkeleton rows={4} />;
    else if (paged.rows.length === 0) {
        const empty = paged.page > 1 ? 'No older lines.' : filtered ? 'No lines match these filters.' : 'Nothing has been recorded yet.';
        body = <p className="m-0 py-3 text-[12.5px] text-mute" data-audit-empty="">{empty}</p>;
    } else {
        body = (
            <ul className="m-0 flex list-none flex-col divide-y divide-line-2 overflow-hidden rounded-[10px] border border-line bg-panel p-0" aria-label="Audit log" data-audit-lines="">
                {paged.rows.map((line) => <LineRow key={line.id} line={line} prefs={prefs} onRoster={onRoster} />)}
            </ul>
        );
    }

    return (
        <ConsolePage page={page} footnoteVerb="see" explainer="Every saved change and purge, signed and kept.">
            <FilterBar
                label="Filter the audit log"
                facets={facets}
                count={{ shown: null, noun: 'lines', nounOne: 'line', order: 'Newest first' }}
                onClearAll={() => { setArea(null); setSigner(null); }}
                className="mb-3"
            />
            <h2 ref={headRef} tabIndex={-1} className="sr-only">Lines, newest first</h2>
            {body}
            {paged.status === 'error' && paged.rows.length > 0 && (
                <p role="alert" className="m-0 mt-2 flex items-center gap-3 text-[12px] text-risk">
                    {"Couldn't read the next page."}
                    <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={paged.retry}>Try again</ActionButton>
                </p>
            )}
            {(paged.hasOlder || paged.hasNewer) && (
                <Pager page={paged.page} pages={null} hasNext={paged.hasOlder} unsure={paged.unsure} noun="lines" nounOne="line" words="time" onPage={(p) => (p > paged.page ? paged.older() : paged.newer())} busy={paged.status === 'loading'} focusRef={headRef} label="Audit log" className="mt-3" />
            )}
        </ConsolePage>
    );
}
