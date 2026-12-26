import React, { useId, useState } from 'react';
import type { IntelAdvisoryRow } from '../../../../lib/intelReads';
import { ActionButton, MonoLabel, Panel } from '../../../shared/ui';
import { useIntelReader } from '../intelClient';
import { inForceAdvisories } from '../intelScreensModel';
import { AdvisoryItem } from './AdvisoriesPage';
import AdvisoryModal from './AdvisoryModal';

/**
 * The advisories on a subject's file (the owner, 7 Dec 2026: managed on the file the way its reports are), on The
 * assessment: those in force first, strongest first, then the rescinded ones on request. Each is the Advisories page's own
 * row (AdvisoryItem) with its acts on the same gates (Amend, Rescind and Keep on warrant:manage and intel:view, Notes, Report,
 * Delete), and Amend opens the same form. Every row is the file's own read (`intel_subject`, the newest 50 the reader
 * clears, every state); nothing is read here. Issue advisory sits on the file's bar, as File report does.
 */
export default function SubjectAdvisories({ rows, cut, now, onChanged }: {
    rows: readonly IntelAdvisoryRow[];
    /** The file's read was cut at its cap: said, never drawn as the whole list. */
    cut: boolean;
    now: number;
    /** A write landed: the file is read again. */
    onChanged: () => void;
}) {
    const { ladder, can } = useIntelReader();
    const headId = useId();
    const [amending, setAmending] = useState<IntelAdvisoryRow | null>(null);
    const [showClosed, setShowClosed] = useState(false);
    const inForce = inForceAdvisories(rows);
    const closed = rows.filter((a) => !a.open);
    const item = (a: IntelAdvisoryRow) => (
        <li key={a.id}>
            <AdvisoryItem a={a} ladder={ladder} can={can} now={now} onAmend={() => setAmending(a)} onChanged={onChanged} showSubject={false} />
        </li>
    );
    return (
        <Panel as="section" padding="none" aria-labelledby={headId} data-testid="subject-advisories">
            <header className="flex items-baseline justify-between gap-3 border-b border-line-2 px-4 py-2.5">
                <MonoLabel as="h3" id={headId} size="sm" tone="accent" weight="semibold">Advisories in force</MonoLabel>
                {inForce.length > 0 && <MonoLabel size="sm" tone="faint">{`${inForce.length}${cut ? '+' : ''}`}</MonoLabel>}
            </header>
            {inForce.length > 0
                ? <ul className="divide-y divide-line-2" aria-label="Advisories in force" data-testid="subject-advisories-open">{inForce.map(item)}</ul>
                : <p className="px-4 py-3 text-[12.5px] text-mute" data-testid="subject-advisories-none">No advisory you can read is in force on this subject.</p>}
            {closed.length > 0 && (
                <div className="border-t border-line-2">
                    <div className="px-4 py-2">
                        <ActionButton size="sm" variant="link" aria-expanded={showClosed} onClick={() => setShowClosed((s) => !s)} data-testid="subject-advisories-closed-toggle">
                            {showClosed ? 'Hide the rescinded ones' : `Rescinded (${closed.length}${cut ? '+' : ''})`}
                        </ActionButton>
                    </div>
                    {showClosed && <ul className="divide-y divide-line-2 border-t border-line-2" aria-label="Rescinded advisories">{closed.map(item)}</ul>}
                </div>
            )}
            {cut && <p className="border-t border-line-2 px-4 py-2 text-[12px] text-mute">Only the newest 50 advisories on this subject were read.</p>}
            {amending && <AdvisoryModal open amend={amending} onClose={() => setAmending(null)} onSaved={onChanged} />}
        </Panel>
    );
}
