// Foundation 07a — the uplift's per-org report, as text.
//
// DETERMINISTIC: orgs by id, steps in registry order, and the ONE timestamp in the header — so two
// runs over the same data print the same bytes below that line (the release-day rehearsal is "repeat
// from a fresh clone).
//
// The report names organisations (slug + id here, the name in `--json`) and so goes to stdout only
// — never to a file in the repo. It carries counts, keys and decision ids; never a member's name,
// never row content, never a raw database message (runner.ts describeUpliftError).

import type { StepReport, UpliftReport } from './types.js';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 1 when any (org, step) failed — the run is partial and a re-run is safe; else 0. */
export function upliftExitCode(report: UpliftReport): 0 | 1 {
    return report.orgs.some((o) => o.steps.some((s) => s.status === 'failed')) ? 1 : 0;
}

function stepLines(step: StepReport, mode: UpliftReport['mode']): string[] {
    const lines: string[] = [];
    lines.push(step.status === 'ok' ? `  ${step.stepId}: ok` : `  ${step.stepId}: FAILED — ${step.error ?? 'no reason recorded'}`);
    const u = step.unmatched;
    const unmatched = u.count === 0
        ? 'unmatched 0'
        : `unmatched ${u.count}${u.ids.length < u.count ? ` (first ${u.ids.length})` : ''}${u.ids.length > 0 ? `: ${u.ids.join(', ')}` : ''}`;
    lines.push(`    carried ${step.carried} · ${unmatched}`);
    if (step.defaulted.length > 0) {
        lines.push(`    defaulted: ${step.defaulted.map((d) => `${d.what} (${d.rule})`).join('; ')}`);
    }
    const n = step.notices;
    lines.push(mode === 'apply'
        ? `    notices: written ${n.written} · already present ${n.alreadyPresent}`
        : `    notices: would write ${n.wouldWrite} · already present ${n.alreadyPresent}`);
    for (const d of n.drift) {
        lines.push(`    drift: ${d.module}/${d.key} (${d.fields.join(', ')}) — the stored row stands`);
    }
    const o = step.owed;
    if (o.written + o.alreadyPresent + o.wouldWrite + o.noRecipient.length === 0) {
        lines.push('    owed work: none');
    } else {
        lines.push(mode === 'apply'
            ? `    owed work: written ${o.written} (${plural(o.recipients, 'row')}) · already present ${o.alreadyPresent}`
            : `    owed work: would write ${o.wouldWrite} · already present ${o.alreadyPresent}`);
        for (const subject of o.noRecipient) {
            lines.push(`    NO RECIPIENT: ${subject} — nobody in the org holds its permission; the next run retries`);
        }
    }
    return lines;
}

export function formatUpliftReport(report: UpliftReport): string {
    const apply = report.mode === 'apply';
    const lines: string[] = [];
    lines.push(`v16 UPLIFT · release ${report.version} · ${apply ? 'APPLY' : 'DRY RUN (nothing is written)'}`);
    lines.push(`started ${report.startedAt}`);
    lines.push(`steps, in order: ${report.steps.map((s) => `${s.id} (${s.module}, ${s.rule})`).join(' · ') || 'none'}`);
    lines.push(`scope: ${report.orgFilter === null ? 'every organisation' : `--org ${report.orgFilter}`}`);
    for (const note of report.notes) lines.push(`note: ${note}`);

    const orgs = [...report.orgs].sort((a, b) => compare(a.id, b.id));
    for (const org of orgs) {
        lines.push('');
        lines.push(`${org.slug} (${org.id})${org.suspended ? ' [SUSPENDED]' : ''}`);
        for (const step of org.steps) lines.push(...stepLines(step, report.mode));
    }

    const steps = orgs.flatMap((o) => o.steps);
    const failedSteps = steps.filter((s) => s.status === 'failed').length;
    const failedOrgs = orgs.filter((o) => o.steps.some((s) => s.status === 'failed')).length;
    const suspended = orgs.filter((o) => o.suspended).length;
    const sum = (pick: (s: StepReport) => number) => steps.reduce((acc, s) => acc + pick(s), 0);
    const notices = apply
        ? `notices written ${sum((s) => s.notices.written)}`
        : `notices would write ${sum((s) => s.notices.wouldWrite)}`;
    const owed = apply
        ? `owed work written ${sum((s) => s.owed.written)}`
        : `owed work would write ${sum((s) => s.owed.wouldWrite)}`;
    lines.push('');
    lines.push(
        `SUMMARY: ${plural(orgs.length, 'org')} (${suspended} suspended) · ${failedOrgs} with a failed step`
        + ` · ${notices} · already present ${sum((s) => s.notices.alreadyPresent)} · drift ${sum((s) => s.notices.drift.length)}`
        + ` · ${owed} · already present ${sum((s) => s.owed.alreadyPresent)} · no recipient ${sum((s) => s.owed.noRecipient.length)}`,
    );
    if (failedSteps > 0) {
        lines.push(`RESULT: PARTIAL — ${plural(failedSteps, 'step')} failed (above); the rest completed, and a re-run is safe`);
    } else {
        lines.push(apply ? 'RESULT: OK' : 'RESULT: OK — a dry run; nothing was written');
    }
    return lines.join('\n');
}
