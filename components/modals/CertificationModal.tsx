import React, { useState, useCallback } from 'react';
import { Certification } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { REFRESH_MONTHS_WORDS, isRefreshMonths } from '../../lib/certCurrency';
import AwardIconInput from '../common/AwardIconInput';
import { ActionButton, Field, Modal, TextArea, TextInput, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface CertificationModalProps {
    isOpen: boolean;
    onClose: () => void;
    certification?: Certification;
}

/** What the refresh field says once its months differ from the saved ones (the server stamps the change now). */
export const REFRESH_COUNTED_WORDS = 'Holders are counted from today.';
/** The saved interval as the field's text: none is empty; unread (`undefined`) is null. */
const refreshText = (c?: Certification): string | null => (c?.refreshMonths === undefined ? null : c.refreshMonths === null ? '' : String(c.refreshMonths));

/**
 * The months the field asks the server for: empty is none (null); a whole number 1 to 60; anything else is refused here
 * in the server's own words before anything is sent.
 */
function refreshMonthsOf(text: string): { ok: true; months: number | null } | { ok: false } {
    const t = text.trim();
    if (t === '') return { ok: true, months: null };
    const n = /^\d+$/.test(t) ? Number(t) : NaN;
    return isRefreshMonths(n) ? { ok: true, months: n } : { ok: false };
}

const CertificationModal: React.FC<CertificationModalProps> = ({ isOpen, onClose, certification }) => {
    const { addCertification, updateCertification } = useMembers();
    const [name, setName] = useState(() => certification?.name || '');
    const [description, setDescription] = useState(() => certification?.description || '');
    const [icon, setIcon] = useState(() => certification?.icon || '');
    const [imageUrl, setImageUrl] = useState(() => certification?.imageUrl || '');
    const [iconMode, setIconMode] = useState<'fa' | 'url'>(() => certification?.imageUrl ? 'url' : 'fa');
    const [refresh, setRefresh] = useState(() => refreshText(certification) ?? '');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const isEditing = !!certification;
    // The interval is set on an existing certificate (admin:update_certification takes it; adding one does not), and
    // only once the one set now was read, so the field never shows "none" for "could not tell".
    const savedRefresh = refreshText(certification);
    const refreshShown = isEditing && savedRefresh !== null;
    const refreshParsed = refreshMonthsOf(refresh);
    const refreshChanged = refreshShown && refreshParsed.ok && refreshParsed.months !== null && refreshParsed.months !== certification?.refreshMonths;

    // Re-initialise the form when the edited entity changes while the dialog stays
    // mounted (the caller can swap `certification` without a remount); the
    // initializers above only cover the mount.
    const [prevCertId, setPrevCertId] = useState(certification?.id);
    if (certification?.id !== prevCertId) {
        setPrevCertId(certification?.id);
        setName(certification?.name || '');
        setDescription(certification?.description || '');
        setIcon(certification?.icon || '');
        setImageUrl(certification?.imageUrl || '');
        setIconMode(certification?.imageUrl ? 'url' : 'fa');
        setRefresh(refreshText(certification) ?? '');
        setIsLoading(false);
        setRefusal(null);
    }

    const handleSubmit = useCallback(async () => {
        if (!name.trim()) return;
        const parsed = refreshMonthsOf(refresh);
        if (refreshShown && !parsed.ok) return;

        setIsLoading(true);
        setRefusal(null);
        const certData = {
            name: name.trim(),
            description: description.trim() || null,
            icon: iconMode === 'fa' ? (icon.trim() || null) : null,
            imageUrl: iconMode === 'url' ? (imageUrl.trim() || null) : null,
        };

        try {
            if (isEditing && certification) {
                // The months the field holds (it is drawn only once the saved ones were read); the same number keeps its
                // set time, a new one counts every holder from now (the server's stamp, never the browser's).
                await updateCertification({ ...certification, ...certData, ...(refreshShown && parsed.ok ? { refreshMonths: parsed.months } : {}) });
            } else {
                await addCertification(certData);
            }
            onClose();
        } catch (err) {
            console.error("Failed to save certification:", err);
            // The server's own words (an interval it refuses, a name it will not take), never a generic line.
            setRefusal(refusalWords(err, 'Could not save the certification. Try again.'));
            setIsLoading(false);
        }
    }, [name, description, icon, imageUrl, iconMode, isEditing, certification, addCertification, updateCertification, onClose, refreshShown, refresh]);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = name !== (certification?.name || '') || description !== (certification?.description || '') || icon !== (certification?.icon || '')
        || imageUrl !== (certification?.imageUrl || '') || refresh !== (refreshText(certification) ?? '');

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Credentials"
            title={isEditing ? 'Edit certification' : 'Create certification'}
            onSubmit={() => { void handleSubmit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={isLoading} disabled={isLoading}>{isEditing ? 'Save changes' : 'Create certification'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Certification name" required>
                    <TextInput
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Basic Flight Certification"
                        autoComplete="off"
                        disabled={isLoading}
                    />
                </Field>
                <Field label="Icon" hint="Optional" control={false}>
                    <AwardIconInput
                        icon={icon}
                        onIconChange={setIcon}
                        imageUrl={imageUrl}
                        onImageUrlChange={setImageUrl}
                        mode={iconMode}
                        onModeChange={setIconMode}
                        fallbackIcon="fa-solid fa-certificate"
                        accentClass="text-accent"
                        disabled={isLoading}
                        iconPlaceholder="e.g. fa-solid fa-user-astronaut"
                        feature="certification"
                    />
                </Field>
                <Field label="Description" hint="Optional">
                    <TextArea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        placeholder="e.g. Passed basic flight and combat manoeuvres training."
                        className="resize-none"
                        disabled={isLoading}
                    />
                </Field>
                {refreshShown && (
                    <div data-testid="cert-refresh">
                        <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
                            <label htmlFor="certRefresh">Needs a refresh every</label>
                            <TextInput
                                type="text"
                                inputMode="numeric"
                                id="certRefresh"
                                value={refresh}
                                onChange={(e) => setRefresh(e.target.value)}
                                placeholder="Never"
                                maxLength={2}
                                aria-describedby="certRefreshWords"
                                aria-invalid={!refreshParsed.ok || undefined}
                                className="w-20 text-center font-mono tabular-nums"
                                disabled={isLoading}
                            />
                            <span>months</span>
                        </div>
                        <p id="certRefreshWords" className="mt-2 min-h-4 text-[12px] text-mute" aria-live="polite" data-testid="cert-refresh-words">
                            {!refreshParsed.ok
                                ? <span className="text-risk">{REFRESH_MONTHS_WORDS}</span>
                                : refreshChanged ? REFRESH_COUNTED_WORDS : null}
                        </p>
                    </div>
                )}
                {isEditing && !refreshShown && (
                    <p className="text-[12px] text-mute" data-testid="cert-refresh-unread">{"Couldn't read its refresh interval."}</p>
                )}
            </div>
        </Modal>
    );
};

export default CertificationModal;
