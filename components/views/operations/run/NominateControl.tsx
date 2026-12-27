import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, MonoLabel, Popover, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { NOMINATION_WHY_MAX, nominationWhyProblem } from '../../../../lib/awards';
import { opRefusalOf } from '../../../../lib/operations/refusal';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const LINE = 'font-mono text-[9px] font-bold uppercase tracking-[0.1em] leading-none';

/**
 * Nominate: a member and one line of why, for the operation's staff and its deputies. The caller draws it only for them and only on a
 * member of this org (runModel's `mayNominateOn`); the member is told nothing until an award lands. `square` sits in a readiness row;
 * `line` among a seat's footer words. Once pressed it is the mark: the nominator has no read of their nominations, so the mark holds for
 * this visit and a second press answers "already".
 */
export default function NominateControl({ operationId, memberId, name, nominated, onNominated, look }: {
    operationId: string;
    memberId: number;
    name: string;
    nominated: boolean;
    onNominated: (memberId: number) => void;
    look: 'square' | 'line';
}) {
    const { rpcAction } = useData();
    const [open, setOpen] = useState(false);
    const [why, setWhy] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const count = Array.from(why.trim()).length;

    if (nominated) {
        return look === 'square'
            ? <span className="grid size-7 flex-none place-items-center text-accent" role="img" aria-label={`${name} is nominated`} data-testid="nominated-mark"><i className="fa-solid fa-medal text-[12px]" aria-hidden="true" /></span>
            : <span className={cx(LINE, 'text-accent')} data-testid="nominated-mark">Nominated</span>;
    }

    const save = async () => {
        const problem = nominationWhyProblem(why);
        if (problem) {
            setError(problem);
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await rpcAction('operation:nominate_award', { operationId, targetUserId: memberId, why });
            setOpen(false);
            onNominated(memberId);
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            placement="bottom-end"
            role="dialog"
            label={`Nominate ${name}`}
            className="w-[min(320px,calc(100vw-24px))]"
            trigger={(props) => (
                <button
                    {...props}
                    type="button"
                    aria-label={`Nominate ${name}`}
                    title={look === 'square' ? 'Nominate' : undefined}
                    data-testid="nominate"
                    className={look === 'square'
                        ? cx('grid size-7 flex-none place-items-center rounded-md border border-line text-dim hover:border-accent-line hover:text-accent max-sm:size-11 motion-safe:transition-colors duration-150', FOCUS)
                        : cx(LINE, 'rounded-sm text-accent hover:text-accent-hover', FOCUS)}
                >
                    {look === 'square' ? <i className="fa-solid fa-medal text-[11px]" aria-hidden="true" /> : 'Nominate'}
                </button>
            )}
        >
            <form
                className="flex flex-col gap-2 p-1.5"
                onSubmit={(e) => { e.preventDefault(); void save(); }}
                data-testid="nominate-form"
            >
                <MonoLabel as="h4" size="xs" weight="bold" tone="accent" className="truncate tracking-[0.14em]">Nominate {name}</MonoLabel>
                <TextInput value={why} onChange={(e) => setWhy(e.target.value)} aria-label="Reason" placeholder="Reason" autoFocus disabled={busy} />
                <div className="flex items-center gap-2">
                    <span className={cx('font-mono text-[10px] tabular-nums', count > NOMINATION_WHY_MAX ? 'text-risk' : 'text-faint')}>{count} / {NOMINATION_WHY_MAX}</span>
                    <span className="flex-1" aria-hidden="true" />
                    <ActionButton type="submit" size="sm" loading={busy}>Nominate</ActionButton>
                </div>
                {error && <p role="alert" className="text-[12px] leading-snug text-risk" data-testid="nominate-error">{error}</p>}
            </form>
        </Popover>
    );
}
