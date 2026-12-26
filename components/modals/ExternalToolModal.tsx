import React, { useEffect, useMemo, useState } from 'react';
import { ExternalTool, ToolAudienceOption } from '../../types';
import { useConfig } from '../../contexts/ConfigContext';
import { readToolAudience, TOOL_AUDIENCE_EVERYONE, TOOL_EDITOR_PERMISSION } from '../../lib/toolAudience';
import { refusalText } from '../../lib/voiceDock';
import ActionButton from '../shared/ui/surface/ActionButton';
import ChoiceCard from '../shared/ui/surface/ChoiceCard';
import Field, { Select, TextArea, TextInput } from '../shared/ui/surface/Field';
import Modal from '../shared/ui/surface/Modal';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface ExternalToolModalProps {
    isOpen: boolean;
    onClose: () => void;
    tool?: ExternalTool;
}

/**
 * What the dialog opens on: `everyone` for a new link; the link's one value; for a value nobody can read (it shows only to
 * the link editors today), the editors' permission, so the save says what the row already does.
 */
function audienceOnOpen(tool: ExternalTool | undefined): string {
    if (!tool) return TOOL_AUDIENCE_EVERYONE;
    const audience = readToolAudience(tool.audience);
    if (audience.kind === 'everyone') return TOOL_AUDIENCE_EVERYONE;
    return audience.kind === 'permission' ? audience.permission : TOOL_EDITOR_PERMISSION;
}

const WHO_SEES_IT = [
    { value: 'everyone', title: 'Everyone' },
    { value: 'permission', title: 'One permission' },
] as const;

const ExternalToolModal: React.FC<ExternalToolModalProps> = ({ isOpen, onClose, tool }) => {
    const { addExternalTool, updateExternalTool, externalTools, listToolAudiences } = useConfig();
    const discardQuestion = useDiscardQuestion();
    const [title, setTitle] = useState(() => tool?.title ?? '');
    const [description, setDescription] = useState(() => tool?.description || '');
    const [url, setUrl] = useState(() => tool?.url || '');
    const [icon, setIcon] = useState(() => tool?.icon || '');
    const [audience, setAudience] = useState<string>(() => audienceOnOpen(tool));
    // The catalogue in its words, asked for when the dialog opens; null while it is on its way, 'failed' said in words.
    const [choices, setChoices] = useState<ToolAudienceOption[] | 'failed' | null>(null);
    useEffect(() => {
        let live = true;
        listToolAudiences().then((c) => { if (live) setChoices(c); }).catch(() => { if (live) setChoices('failed'); });
        return () => { live = false; };
    }, [listToolAudiences]);
    const byCategory = useMemo(() => {
        const groups = new Map<string, ToolAudienceOption[]>();
        for (const c of Array.isArray(choices) ? choices : []) groups.set(c.category, [...(groups.get(c.category) ?? []), c]);
        return [...groups.entries()];
    }, [choices]);
    const [category, setCategory] = useState(() => tool?.category || '');
    const [isLoading, setIsLoading] = useState(false);
    // The writer's own words: a link whose permission left the catalogue opens on it and will not save, and this says why.
    const [refusal, setRefusal] = useState<string | null>(null);
    const isEditing = !!tool;

    // Re-init every field when the entity changes. Track by id (not object identity) so a same-row realtime update doesn't
    // clobber unsaved edits.
    const [prevToolId, setPrevToolId] = useState(tool?.id);
    if (tool?.id !== prevToolId) {
        setPrevToolId(tool?.id);
        setTitle(tool?.title ?? '');
        setDescription(tool?.description || '');
        setUrl(tool?.url || '');
        setIcon(tool?.icon || '');
        setAudience(audienceOnOpen(tool));
        setCategory(tool?.category || '');
        setIsLoading(false);
        setRefusal(null);
    }

    // Suggest categories the org has already used so admins reuse names
    // instead of fragmenting "Logistics" / "logistics" / "logistic".
    const existingCategories = useMemo(
        () => Array.from(new Set(externalTools.map(t => t.category).filter((c): c is string => !!c && !!c.trim()))).sort(),
        [externalTools]
    );

    const save = async () => {
        if (!title.trim() || !url.trim() || !icon.trim()) return;

        setIsLoading(true);
        setRefusal(null);
        const toolData = {
            title: title.trim(),
            description: description.trim(),
            url: url.trim(),
            icon: icon.trim(),
            audience: [audience],
            category: category.trim() || undefined,
            // Preserve existing sortOrder on edit; new links land at 0 and get
            // pushed around with the up/down arrows on Console › Links.
            sortOrder: isEditing && tool ? tool.sortOrder : undefined,
        };

        try {
            if (isEditing && tool) {
                await updateExternalTool({ ...tool, ...toolData });
            } else {
                await addExternalTool(toolData);
            }
            onClose();
        } catch (err) {
            setRefusal(refusalText(err, 'This link was not saved. Try again.'));
            setIsLoading(false);
        }
    };

    const everyone = audience === TOOL_AUDIENCE_EVERYONE;
    const inChoices = Array.isArray(choices) && choices.some((c) => c.name === audience);

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            size="standard"
            title={isEditing ? 'Edit link' : 'New link'}
            dirty={title !== (tool?.title ?? '') || description !== (tool?.description || '') || url !== (tool?.url || '') || icon !== (tool?.icon || '')
                || audience !== audienceOnOpen(tool) || category !== (tool?.category || '')}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void save(); }}
            footer={(
                <>
                    {refusal && (
                        <p role="alert" className="mr-auto flex min-w-0 items-start gap-1.5 self-center text-[12.5px] text-risk">
                            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                            <span className="min-w-0 wrap-break-word">{refusal}</span>
                        </p>
                    )}
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading}>{isEditing ? 'Save changes' : 'Add link'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Title" required>
                    <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g., Coriolis Ship Builder" autoComplete="off" />
                </Field>
                <Field label="Category" hint="Links in a category are grouped together. Leave blank to file under General.">
                    <TextInput
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        placeholder="e.g., Theorycraft, Logistics, Reference"
                        list="external-tool-category-suggestions"
                        autoComplete="off"
                    />
                </Field>
                {existingCategories.length > 0 && (
                    <datalist id="external-tool-category-suggestions">
                        {existingCategories.map(c => <option key={c} value={c} />)}
                    </datalist>
                )}
                <Field label="Address" required>
                    <TextInput type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://coriolis.io" className="font-mono" autoComplete="off" />
                </Field>
                <Field label="Font Awesome icon" required>
                    <div className="flex items-center gap-3">
                        <TextInput value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="e.g., fa-solid fa-ship" className="font-mono" autoComplete="off" />
                        {icon && (
                            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-well">
                                <i className={`${icon} text-lg text-accent`} aria-hidden="true" />
                            </span>
                        )}
                    </div>
                </Field>
                <Field label="Description" required>
                    <TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} placeholder="A tool for theorycrafting ship builds." className="resize-none" />
                </Field>
                <ChoiceCard
                    name="tool-audience"
                    legend="Who sees it"
                    legendStyle="label"
                    density="row"
                    options={WHO_SEES_IT}
                    value={everyone ? 'everyone' : 'permission'}
                    onChange={(which) => {
                        if (which === 'everyone') setAudience(TOOL_AUDIENCE_EVERYONE);
                        else if (everyone) setAudience(tool && readToolAudience(tool.audience).kind !== 'everyone' ? audienceOnOpen(tool) : TOOL_EDITOR_PERMISSION);
                    }}
                />
                {!everyone && (
                    <Field
                        label="The permission"
                        error={choices === 'failed' ? 'The permissions could not be read. Close this and try again to choose another.' : undefined}
                    >
                        <Select value={audience} onChange={(e) => setAudience(e.target.value)}>
                            {/* The value on the link until the catalogue answers, or if it could not. */}
                            {!inChoices && <option value={audience}>{tool?.audienceWords && audienceOnOpen(tool) === audience ? tool.audienceWords : audience}</option>}
                            {byCategory.map(([group, options]) => (
                                <optgroup key={group} label={group}>
                                    {options.map((o) => <option key={o.name} value={o.name}>{o.words}</option>)}
                                </optgroup>
                            ))}
                        </Select>
                    </Field>
                )}
            </div>
        </Modal>
    );
};

export default ExternalToolModal;
