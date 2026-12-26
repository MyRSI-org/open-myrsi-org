import React, { useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { ActionButton, CheckCards, Field, Modal, Switch, TextInput } from '../../../shared/ui';
import WikiEditor from '../../wiki/WikiEditor';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { SECRECY_LINE } from '../elections/electionRecordModel';

/**
 * Raise a motion. The question, what it is about, a secret ballot, and the offices whose seats may vote (none: every member
 * who takes part). The vote is opened later, on the motion's record, for 1 to 72 hours.
 */
export default function MotionEditor({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number | null) => void }) {
    const { rpcAction } = useData();
    const { governmentPositions } = useGovernment();
    const discardQuestion = useDiscardQuestion();
    const [title, setTitle] = useState('');
    const descriptionRef = useRef<unknown>({});
    // Something written in the description (the editor reports a person's edits only; emptied again, it holds nothing).
    const [described, setDescribed] = useState(false);
    const empty = useMemo(() => ({}), []);
    const [secret, setSecret] = useState(false);
    const [restricted, setRestricted] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        if (!title.trim()) { setError('Say what the motion is.'); return; }
        setBusy(true);
        setError(null);
        try {
            const d = descriptionRef.current as Record<string, unknown> | null;
            const created = await rpcAction('gov:create_motion', {
                motionData: {
                    title: title.trim(),
                    description: d && Object.keys(d).length > 0 ? d : null,
                    isSecretBallot: secret,
                    restrictedToPositionIds: restricted.length > 0 ? restricted.map(Number) : null,
                },
            }) as { id?: unknown } | null;
            onSaved(typeof created?.id === 'number' ? created.id : null);
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'The motion was not raised. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            size="wide"
            onClose={() => { if (!busy) onClose(); }}
            title="Raise a motion"
            dirty={title !== '' || described || secret || restricted.length > 0}
            confirmDiscard={discardQuestion}
            consequence="One decision, voted on in hours. Nobody votes until the vote is opened."
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy} data-testid="motion-editor-save">Raise it</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="motion-editor">
                {error && <p role="alert" className="rounded-lg border border-risk/35 bg-risk/8 px-3 py-2 text-[13px] text-ink">{error}</p>}
                <Field label="The motion" required hint='Put it as a decision: "That the Assembly approves…"'>
                    <TextInput value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
                </Field>
                <Field label="What it is about (optional)" control={false}>
                    <div className="rounded-lg border border-line bg-well">
                        <WikiEditor profile="wiki" content={empty} editable onChange={(json) => { descriptionRef.current = json; setDescribed(JSON.stringify(json ?? {}).includes('"text":')); }} />
                    </div>
                </Field>
                <div className="flex flex-col gap-1.5">
                    <Switch label="Secret ballot" hint="The result stays hidden until the vote closes." checked={secret} onChange={setSecret} disabled={busy} />
                    {secret && <p className="pl-1 text-[12px] text-mute" data-testid="motion-secrecy">{SECRECY_LINE}</p>}
                </div>
                {governmentPositions.length > 0 && (
                    <CheckCards
                        name="motion-offices"
                        legend="Who may vote (optional)"
                        legendStyle="label"
                        options={governmentPositions.map((p) => ({ value: String(p.id), title: p.name }))}
                        value={restricted}
                        onToggle={(v) => setRestricted((r) => (r.includes(v) ? r.filter((x) => x !== v) : [...r, v]))}
                        columns={3}
                    />
                )}
                <p className="-mt-2 text-[12px] text-mute">{restricted.length === 0 ? 'No office chosen: every member who takes part may vote.' : 'Only members seated in the chosen offices may vote.'}</p>
            </div>
        </Modal>
    );
}
