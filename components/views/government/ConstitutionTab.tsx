import React, { useRef, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, MonoLabel } from '../../shared/ui';
import WikiEditor from '../wiki/WikiEditor';
import { printConstitution } from './constitution/printConstitution';
import { governmentTypeLabel } from '../../../lib/governmentTemplates';

/**
 * The constitution: the founding document in the serif, printable on its own clean page (Print sets it alone, black on
 * white, no app around it), and for a government administrator the wiki editor it has always had (images uploaded to the
 * org, signed). The member's Constitution page and the console's Government page draw this one component; inside the
 * module shell (`embedded`) the header carries Edit.
 */
const EMPTY_CONSTITUTION: Record<string, never> = {};

interface ConstitutionTabProps {
    governmentConfig: { name?: string | null; constitutionContent?: unknown; governmentType?: string | null } | null | undefined;
    canAdmin: boolean;
    /** Inside the module shell, whose header names the page and carries its verb (Edit or Draft the constitution). */
    embedded?: boolean;
    /** The shell's header asked to edit (or draft) the constitution. */
    editOpen?: boolean;
    /** The editor the shell opened was closed (cancelled or saved). */
    onEditClose?: () => void;
    /**
     * In the console's Government page: the page's own column (no centring), and no second name on the card, since the
     * page's header row already names the government.
     */
    inConsole?: boolean;
}

const hasContent = (c: unknown): boolean => !!c && typeof c === 'object' && Object.keys(c as object).length > 0;

const ConstitutionTab: React.FC<ConstitutionTabProps> = ({ governmentConfig, canAdmin, embedded = false, editOpen = false, onEditClose, inConsole = false }) => {
    const { rpcAction } = useData();
    const { refreshGovernment } = useGovernment();
    const { addToast } = useNotification();
    const [ownEditing, setOwnEditing] = useState(false);
    const documentRef = useRef<HTMLDivElement>(null);
    const isEditing = canAdmin && (ownEditing || editOpen);
    const setIsEditing = (on: boolean) => {
        setOwnEditing(on);
        if (!on) onEditClose?.();
    };

    const content = governmentConfig?.constitutionContent;
    const hasConstitution = hasContent(content);
    const name = governmentConfig?.name?.trim() || 'The government';
    // The document is joined by the shape it was founded as, in the past tense. Never what that template decides, said in
    // the present: Setup can rename the type and office edits move the powers after founding, so the template's words could
    // describe a government that does not exist (F review).
    const type = typeof governmentConfig?.governmentType === 'string' ? governmentConfig.governmentType : '';
    const typeWords = type ? governmentTypeLabel(type) : null;

    const save = async (json: unknown) => {
        try {
            await rpcAction('gov:update_constitution', { content: json });
            setIsEditing(false);
            await refreshGovernment();
        } catch (err) {
            addToast('The constitution was not saved', <i className="fa-solid fa-circle-exclamation" />, '', {
                variant: 'error',
                description: err instanceof Error && err.message ? err.message : 'Try again.',
            });
        }
    };

    // One column: centred in the module, the console page's own column there.
    const column = inConsole ? 'max-w-[820px]' : 'mx-auto max-w-3xl';

    const print = () => {
        const root = documentRef.current;
        const html = root?.querySelector('.ProseMirror')?.innerHTML ?? root?.innerHTML ?? '';
        printConstitution(name, html);
    };

    if (isEditing) {
        return (
            <section className={`${column} rounded-xl border border-line bg-panel p-4 md:p-6`} aria-label={hasConstitution ? 'Edit the constitution' : 'Draft the constitution'} data-testid="constitution-editor">
                <h2 className="mb-4 flex items-center gap-2 text-[16px] font-semibold text-ink">
                    <i className="fa-solid fa-scroll text-[13px] text-accent" aria-hidden="true" />
                    {hasConstitution ? 'Edit the constitution' : 'Draft the constitution'}
                </h2>
                <WikiEditor
                    profile="wiki"
                    uploadFeature="government"
                    content={content || EMPTY_CONSTITUTION}
                    editable={true}
                    onSave={save}
                    onCancel={() => setIsEditing(false)}
                />
            </section>
        );
    }

    if (!hasConstitution) {
        return (
            <div className={`${column} py-12 text-center`} data-testid="constitution-empty">
                <i className="fa-solid fa-scroll mb-3 text-[28px] text-faint" aria-hidden="true" />
                <p className="text-[14px] text-mute">No constitution has been drafted yet.</p>
                {canAdmin && !embedded && (
                    <ActionButton variant="ghost" size="sm" className="mx-auto mt-3 max-md:min-h-11" onClick={() => setIsEditing(true)} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />}>
                        Draft the constitution
                    </ActionButton>
                )}
            </div>
        );
    }

    return (
        <article className={`sf-enter ${column} overflow-hidden rounded-xl border border-line bg-panel`} aria-label={`${name}, constitution`} data-testid="constitution-document">
            <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-2 px-4 py-3 md:px-6">
                <div className="min-w-0 flex-1 basis-[200px]">
                    <MonoLabel as="p" size="xs" tone="accent">Constitution</MonoLabel>
                    {!inConsole && <p className="mt-0.5 font-serif text-[18px] font-semibold leading-snug text-ink text-pretty">{name}</p>}
                </div>
                {/* The two acts stay together, whatever the width. */}
                <span className="flex flex-none items-center gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={print} className="max-md:min-h-11" icon={<i className="fa-solid fa-print text-[10px]" aria-hidden="true" />} data-testid="constitution-print">
                        Print
                    </ActionButton>
                    {canAdmin && !embedded && (
                        <ActionButton variant="ghost" size="sm" onClick={() => setIsEditing(true)} className="max-md:min-h-11" icon={<i className="fa-solid fa-pen text-[10px]" aria-hidden="true" />} data-testid="constitution-edit">
                            Edit
                        </ActionButton>
                    )}
                </span>
            </header>
            {!inConsole && typeWords && (
                <div className="flex items-start gap-3 border-b border-line-2 bg-well/40 px-4 py-3 md:px-6" data-testid="constitution-template">
                    <i className="fa-solid fa-landmark mt-0.5 text-[12px] text-accent" aria-hidden="true" />
                    <p className="min-w-0 text-[12.5px] leading-relaxed text-mute">
                        Founded as <span className="font-semibold text-ink-2">{typeWords}</span>
                    </p>
                </div>
            )}
            <div ref={documentRef} className="px-4 py-5 font-serif text-[15px] leading-[1.7] text-ink md:px-8 md:py-7" data-constitution-body="">
                <WikiEditor content={content} editable={false} />
            </div>
        </article>
    );
};

export default ConstitutionTab;
