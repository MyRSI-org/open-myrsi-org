import React, { useMemo, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { refusalText } from '../../../../../lib/voiceDock';
import { MARK_FLOOR, pickedColour } from '../../../../../lib/orgTheme';
import { useDocumentGround } from '../../../../../hooks/useDocumentGround';
import type { ServiceTypeConfig } from '../../../../../types';
import { ActionButton, Banner, Field, Modal, TextArea, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { DEFAULT_SERVICE_TYPE_COLOUR, draftOf, serviceTypePayload, serviceTypeProblems, type ServiceTypeDraft } from './serviceTypesModel';

/**
 * A service type, made or changed (was the WindowFrame ServiceTypeModal). Its name, its icon and colour with the
 * glyph drawn as clients see it, its description, the Discord channel its new requests post to (empty: the default
 * request channel on Connections › Discord), and whether it is offered on the new-request form. Save sends the six
 * fields by name (serviceTypePayload) and the id on an edit; a refusal stays in the dialog in the server's words.
 */
export default function ServiceTypeDialog({ type, onClose }: { type: ServiceTypeConfig | null; onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { addServiceType, updateServiceType } = useConfig();
    const start = useMemo(() => draftOf(type), [type]);
    const [d, setD] = useState<ServiceTypeDraft>(start);
    const [tried, setTried] = useState(false);
    // The preview draws the glyph as the ground the page wears draws it (lib/orgTheme.ts pickedColour); the picker holds it as stored.
    const ground = useDocumentGround();
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const problems = serviceTypeProblems(d);
    const set = <K extends keyof ServiceTypeDraft>(key: K, value: ServiceTypeDraft[K]) => setD((x) => ({ ...x, [key]: value }));

    const save = async () => {
        setTried(true);
        if (Object.keys(problems).length > 0) return;
        setSaving(true);
        setRefusal(null);
        try {
            const body = serviceTypePayload(d, type ? type.id : null);
            if (type) await updateServiceType(body);
            else await addServiceType(body);
            onClose();
        } catch (e) {
            setRefusal(refusalText(e, 'The service type was not saved. Try again in a moment.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={type ? `Edit ${type.name}` : 'New service type'}
            eyebrow={type ? 'Service type' : undefined}
            size="standard"
            dirty={JSON.stringify(d) !== JSON.stringify(start)}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} className="max-md:min-h-11">Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} className="max-md:min-h-11" data-testid="service-type-save">
                        {type ? 'Save the type' : 'Create the type'}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="service-type-dialog">
                <Field label="Name" required hint="Clients and members pick it when they file a request." error={tried ? problems.name : undefined}>
                    <TextInput value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={80} placeholder="Transport" autoComplete="off" data-testid="service-type-name" />
                </Field>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-end gap-3">
                    <Field label="Icon" required error={tried ? problems.icon : undefined}>
                        <TextInput
                            value={d.icon}
                            onChange={(e) => set('icon', e.target.value)}
                            placeholder="fa-solid fa-shuttle-space"
                            autoComplete="off"
                            spellCheck={false}
                            className="font-mono text-[12px]"
                            data-testid="service-type-icon"
                        />
                    </Field>
                    <Field label="Colour">
                        <input
                            type="color"
                            value={d.color || DEFAULT_SERVICE_TYPE_COLOUR}
                            onChange={(e) => set('color', e.target.value)}
                            className="h-10 w-12 cursor-pointer rounded-lg border border-line bg-well p-1"
                            data-testid="service-type-colour"
                        />
                    </Field>
                    <span className="mb-px flex size-10 items-center justify-center rounded-lg border border-line bg-well" aria-hidden="true">
                        {d.icon.trim() && <i className={`${d.icon.trim()} text-[16px]`} style={{ color: pickedColour(d.color || DEFAULT_SERVICE_TYPE_COLOUR, ground, MARK_FLOOR) ?? undefined }} />}
                    </span>
                </div>
                <Field label="Description">
                    <TextArea value={d.description} onChange={(e) => set('description', e.target.value)} rows={3} maxLength={500} data-testid="service-type-description" />
                </Field>
                <Field
                    label="Discord channel ID"
                    hint="New requests of this type post here. Empty uses the request channel on Connections › Discord."
                    error={tried ? problems.discordChannelId : undefined}
                >
                    <TextInput
                        value={d.discordChannelId}
                        onChange={(e) => set('discordChannelId', e.target.value)}
                        inputMode="numeric"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="1234567890123456789"
                        className="font-mono text-[12px]"
                        data-testid="service-type-channel"
                    />
                </Field>
                <label className="flex cursor-pointer items-start gap-3">
                    <input
                        type="checkbox"
                        checked={d.isActive}
                        onChange={(e) => set('isActive', e.target.checked)}
                        className="mt-[3px] size-4 shrink-0 cursor-pointer accent-accent"
                        data-testid="service-type-active"
                    />
                    <span>
                        <span className="block text-[13.5px] font-medium text-ink">Offered on the new-request form</span>
                        <span className="block text-[12.5px] leading-[1.5] text-mute">A hidden type stays on the requests already filed.</span>
                    </span>
                </label>
                {refusal && <Banner tone="risk" variant="boxed" title={refusal} data-testid="service-type-refusal" />}
            </div>
        </Modal>
    );
}
