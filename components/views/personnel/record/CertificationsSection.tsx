import React from 'react';
import AwardIcon from '../../../common/AwardIcon';
import { MemberChip, MonoLabel } from '../../../shared/ui';
import { NEEDS_REVIEW_WORDS } from '../../../../lib/certCurrency';
import type { FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord } from '../../../../types';
import RecordSection, { EmptyLine } from './RecordSection';
import { dayMonthYear, monthYear } from './recordFormat';

/**
 * Certifications: what the Academy signed this member off for, when, and by whom. Drawn as badges: a seal with
 * the certificate's own image or icon, its name, the month, the signer. One past its refresh interval says "Needs
 * review" from the server's `needsReview`: the member keeps it.
 */
interface CertificationsSectionProps {
    rows: PersonnelRecord['certifications'];
    prefs: FormatPrefs;
    loading: boolean;
    enterIndex?: number;
}

export default function CertificationsSection({ rows, prefs, loading, enterIndex }: CertificationsSectionProps) {
    const sorted = [...rows].sort((a, b) => (a.awardedAt < b.awardedAt ? 1 : a.awardedAt > b.awardedAt ? -1 : 0));
    return (
        <RecordSection
            id="record-certifications"
            title="Certifications"
            owner="academy"
            count={rows.length}
            state={loading ? 'loading' : 'ok'}
            icon="fa-solid fa-certificate"
            tone="ok"
            enterIndex={enterIndex}
        >
            {sorted.length === 0 ? (
                <EmptyLine>None yet.</EmptyLine>
            ) : (
                <ul className="grid grid-cols-[repeat(auto-fit,minmax(12.5rem,1fr))] gap-2" aria-label="Certification badges">
                    {sorted.map((c) => (
                        <li
                            key={`${c.id}-${c.awardedAt}`}
                            className="group/badge flex items-start gap-2.5 rounded-[10px] border border-line-2 bg-well/50 p-2.5 min-w-0 transition-[translate,border-color] duration-(--dur-fast) ease-standard hover:-translate-y-0.5 hover:border-ok/40"
                        >
                            {/* The seal: a ring in the Academy's green around the certificate's own mark. */}
                            <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full border border-ok/45 bg-ok/10 text-ok text-[13px] shadow-[inset_0_0_0_3px_var(--color-panel)]">
                                <AwardIcon imageUrl={c.imageUrl} icon={c.icon} fallbackIcon="fa-solid fa-certificate" className="size-4" alt="" />
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-[13px] font-medium leading-tight text-ink wrap-break-word">{c.name}</span>
                                <MonoLabel size="xs" tone="faint" className="mt-1 block tabular-nums">{monthYear(c.awardedAt, prefs.timezone)}</MonoLabel>
                                {c.needsReview === true && (
                                    <MonoLabel size="xs" tone="warn" className="mt-1 block" data-testid="certification-needs-review">{NEEDS_REVIEW_WORDS}</MonoLabel>
                                )}
                                {/* A claim signed by a deleted member keeps its force, and says who in words. */}
                                {c.byFormer ? (
                                    <span className="block text-[11.5px] text-mute" data-signed-former="">{`Assessed by a former member, ${dayMonthYear(c.awardedAt, prefs.timezone)}`}</span>
                                ) : c.awardedBy && (
                                    <span className="block truncate text-[11.5px] text-mute">by <MemberChip person={c.awardedBy} density="inline" /></span>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </RecordSection>
    );
}
