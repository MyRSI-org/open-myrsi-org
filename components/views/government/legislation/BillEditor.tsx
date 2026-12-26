import React, { useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, Field, Modal, Segmented, Select, Switch, TextArea, TextInput, type PageCrumb } from '../../../shared/ui';
import GovFormPage from '../shell/GovFormPage';
import { useLeaveForm } from '../shell/useLeaveForm';
import WikiEditor from '../../wiki/WikiEditor';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import type { GovernmentPosition } from '../../../../types';
import { ACTS_CUT_WORDS, useActsInForce } from './useActsInForce';

/**
 * Draft a bill, or edit your own Draft (the author's own Draft only; the server checks the author and the status on the
 * read and the write). A new bill may name the act IN FORCE it amends or repeals, chosen from the statute book's acts in
 * force; an edit keeps what it names. The sponsor is one of the author's own proposing offices (the server refuses any
 * other). An edit sends the sponsor ONLY when it was changed, so a draft whose sponsoring office its author no longer
 * holds (a term ended, the office lost the power) still saves, and its author can still clear it. A refusal is said in the
 * form, in the server's words.
 *
 * Editing a draft is the bill's own page in edit mode (`form=edit` on its address, `page` given;
 * shell/GovFormPage.tsx), its body the wiki editor with its explicit Save kept and the discard question on Cancel and
 * the crumbs. Drafting a new bill stays the dialog.
 */
export interface BillDraft {
    id: number;
    title: string;
    summary: string | null;
    body: unknown;
    sponsorOfficeId: number | null;
    /** The stored sponsor's name, for a sponsor its author no longer holds (it is kept unless changed). */
    sponsorOfficeName?: string | null;
    isConstitutionalAmendment: boolean;
    parent: { id: number; title: string; action: 'amends' | 'repeals' } | null;
}

type Office = Pick<GovernmentPosition, 'id' | 'name'>;

export default function BillEditor({ offices, editing, onClose, onSaved, page }: {
    /** The author's own live proposing offices (the sponsor choices). */
    offices: readonly Office[];
    editing?: BillDraft;
    onClose: () => void;
    onSaved: (id: number | null) => void;
    /** Given: a page of its own under these crumbs (the bill's record in edit mode), never the dialog. */
    page?: { icon: string; crumbs: readonly PageCrumb[]; bodyClassName?: string };
}) {
    const { rpcAction } = useData();
    const [title, setTitle] = useState(editing?.title ?? '');
    const discardQuestion = useDiscardQuestion();
    const [summary, setSummary] = useState(editing?.summary ?? '');
    const bodyRef = useRef<unknown>(editing?.body ?? {});
    // The body counts once it differs from what the editor opened with (the editor reports a person's edits only).
    const [bodyChanged, setBodyChanged] = useState(false);
    const initialBody = useMemo(() => (editing?.body && typeof editing.body === 'object' ? editing.body : {}), [editing]);
    const storedSponsor: number | '' = editing ? (editing.sponsorOfficeId ?? '') : '';
    const [sponsor, setSponsor] = useState<number | ''>(editing ? storedSponsor : (offices.length === 1 ? offices[0].id : ''));
    // The stored sponsor stays a choice even when its author no longer holds it: kept as it is unless they change it.
    const keptSponsor = editing && editing.sponsorOfficeId !== null && !offices.some((o) => o.id === editing.sponsorOfficeId)
        ? { id: editing.sponsorOfficeId, name: editing.sponsorOfficeName || 'The office it names now' }
        : null;
    const [amendment, setAmendment] = useState(editing?.isConstitutionalAmendment ?? false);
    const [parentId, setParentId] = useState<number | ''>('');
    const [action, setAction] = useState<'amends' | 'repeals'>('amends');
    const acts = useActsInForce(!editing);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [openedSponsor] = useState(sponsor);
    const dirty = title !== (editing?.title ?? '') || summary !== (editing?.summary ?? '') || bodyChanged || sponsor !== openedSponsor
        || amendment !== (editing?.isConstitutionalAmendment ?? false) || parentId !== '' || action !== 'amends';
    const leave = useLeaveForm(dirty && !busy, discardQuestion, onClose);

    const submit = async () => {
        if (!title.trim()) { setError('Give the bill a title.'); return; }
        setBusy(true);
        setError(null);
        try {
            if (editing) {
                await rpcAction('gov:update_legislation', {
                    legislationId: editing.id,
                    updates: {
                        title: title.trim(), summary: summary.trim() || null, body: bodyRef.current ?? {}, isConstitutionalAmendment: amendment,
                        // Only a changed sponsor is sent: the server checks a named sponsor against the author's LIVE seats, so
                        // resending one they no longer hold would refuse every save of the draft.
                        ...(sponsor !== storedSponsor ? { sponsorPositionId: sponsor || null } : {}),
                    },
                });
                onSaved(editing.id);
            } else {
                const created = await rpcAction('gov:create_legislation', {
                    legislationData: {
                        title: title.trim(),
                        summary: summary.trim() || null,
                        body: bodyRef.current ?? {},
                        sponsorPositionId: sponsor || null,
                        isConstitutionalAmendment: amendment,
                        ...(parentId ? { parentLegislationId: parentId, parentAction: action } : {}),
                    },
                }) as { id?: unknown } | null;
                onSaved(typeof created?.id === 'number' ? created.id : null);
            }
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'The bill was not saved. Try again.');
        } finally {
            setBusy(false);
        }
    };

    const formTitle = editing ? 'Edit your draft' : 'Draft a bill';
    const consequence = editing ? 'Only you can see a draft until you propose it.' : 'It stays a draft, seen only by you, until you propose it.';
    const footer = (
        <>
            <ActionButton variant="ghost" onClick={page ? () => { void leave(); } : onClose} disabled={busy}>Cancel</ActionButton>
            <ActionButton type="submit" loading={busy} data-testid="bill-editor-save">{editing ? 'Save draft' : 'Save as draft'}</ActionButton>
        </>
    );
    const fields = (
            <div className="flex flex-col gap-4" data-testid="bill-editor">
                {error && <p role="alert" className="rounded-lg border border-risk/35 bg-risk/8 px-3 py-2 text-[13px] text-ink" data-testid="bill-editor-error">{error}</p>}
                <Field label="Title" required>
                    <TextInput value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} disabled={busy} placeholder="An Act concerning salvage" />
                </Field>
                {(offices.length > 0 || keptSponsor) && (
                    <Field label="Sponsoring office" hint={keptSponsor && sponsor === keptSponsor.id ? "You no longer hold this office. It stays unless you change it." : 'One of your own offices that can propose bills.'}>
                        <Select value={sponsor === '' ? '' : String(sponsor)} onChange={(e) => setSponsor(e.target.value ? Number(e.target.value) : '')} disabled={busy} data-testid="bill-editor-sponsor">
                            <option value="">None</option>
                            {keptSponsor && <option value={keptSponsor.id}>{keptSponsor.name}</option>}
                            {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Summary" hint="One or two lines, shown in the lists.">
                    <TextArea value={summary} maxLength={600} onChange={(e) => setSummary(e.target.value)} disabled={busy} />
                </Field>
                <Field label="The text" control={false}>
                    <div className="rounded-lg border border-line bg-well">
                        <WikiEditor profile="wiki" uploadFeature="legislation" content={initialBody} editable onChange={(json) => { bodyRef.current = json; setBodyChanged(JSON.stringify(json) !== JSON.stringify(initialBody)); }} />
                    </div>
                </Field>
                {!editing && (
                    <div className="flex flex-col gap-3 rounded-lg border border-line-2 px-3.5 py-3" data-testid="bill-editor-parent">
                        <Field label="Amends or repeals an act (optional)" hint={acts.state === 'ok' && acts.cut ? ACTS_CUT_WORDS : undefined}>
                            {acts.state === 'unavailable'
                                ? <p className="text-[12.5px] text-mute" data-testid="bill-editor-acts-unavailable">{"The acts in force couldn't be read, so this bill can't name one now."}</p>
                                : (
                                    <Select value={parentId === '' ? '' : String(parentId)} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : '')} disabled={busy || acts.state === 'loading'}>
                                        <option value="">{acts.state === 'loading' ? 'Reading the acts in force' : 'A new act'}</option>
                                        {acts.state === 'ok' && acts.rows.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                                    </Select>
                                )}
                        </Field>
                        {parentId !== '' && (
                            <Segmented
                                label="What this bill does to it"
                                size="sm"
                                options={[{ value: 'amends', label: 'Amends it' }, { value: 'repeals', label: 'Repeals it' }]}
                                value={action}
                                onChange={(v: string) => setAction(v === 'repeals' ? 'repeals' : 'amends')}
                            />
                        )}
                    </div>
                )}
                {editing?.parent && (
                    <p className="text-[12.5px] text-mute">{`${editing.parent.action === 'repeals' ? 'Repeals' : 'Amends'} ${editing.parent.title}. A draft keeps the act it names.`}</p>
                )}
                <Switch label="Constitutional amendment" checked={amendment} onChange={setAmendment} disabled={busy} />
            </div>
    );

    if (page) {
        return (
            <GovFormPage icon={page.icon} crumbs={page.crumbs} bodyClassName={page.bodyClassName} title={formTitle} consequence={consequence} leave={leave} onSubmit={() => { void submit(); }} footer={footer} data-testid="bill-editor-page">
                {fields}
            </GovFormPage>
        );
    }
    return (
        <Modal
            open
            size="wide"
            onClose={() => { if (!busy) onClose(); }}
            title={formTitle}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            consequence={consequence}
            onSubmit={() => { void submit(); }}
            footer={footer}
        >
            {fields}
        </Modal>
    );
}
