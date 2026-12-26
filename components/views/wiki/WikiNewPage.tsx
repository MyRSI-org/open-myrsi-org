import React, { useState } from 'react';
import type { WikiPage } from '../../../types';
import type { WikiTemplate } from '../../../lib/wiki/vocab';
import Field, { TextInput } from '../../shared/ui/surface/Field';
import ChoiceCard from '../../shared/ui/surface/ChoiceCard';
import ActionButton from '../../shared/ui/surface/ActionButton';
import WikiEditor from './WikiEditor';
import WikiPageSettings from './WikiPageSettings';
import { WIKI_TEMPLATE_CHOICES, type WikiSettingsValue } from './editor/wikiAuthoringModel';
import { WIKI_READ_COLUMN, WIKI_WIDE_CENTRE } from './wikiColumn';

/**
 * New page: the four template cards, each under its layout sketch, and Plain (its own sketch), then the title, the parent,
 * the level and the caveats, then the words in the one editor. Written from red words (Wanted's or a link's Write it), the
 * title starts as those words and the create binds the red links that hold them (`fromWanted`, the server's rule). A
 * refusal is said in the server's words and the words typed stay.
 */
export interface WikiNewPageStart { parentId: string | null; words: string | null }

export interface WikiNewPageProps {
    start: WikiNewPageStart;
    allPages: WikiPage[];
    onCreate: (data: Record<string, unknown>) => Promise<void>;
    onCancel: () => void;
}

const EMPTY_CONTENT = {};

const BAR = 'block h-1.5 rounded-full bg-line-strong';
const LINE = 'block h-1 rounded-full bg-line-strong/50';

/** 1c's sketch above each template's title: what sits above the words, in bars (decorative; the card's words say it). */
function TemplateSketch({ template }: { template: WikiTemplate }) {
    const frame = 'flex h-10 flex-col justify-center gap-1.5';
    switch (template) {
        case 'doctrine':
            return (
                <span className={frame} data-wiki-template-sketch={template}>
                    <span className="block h-1.5 w-8 rounded-full bg-accent" />
                    <span className={`${BAR} w-3/4`} />
                    <span className="flex gap-1.5"><span className="block h-3.5 flex-1 rounded-sm bg-accent/25" /><span className="block h-3.5 w-8 rounded-sm bg-line-strong" /></span>
                </span>
            );
        case 'lore':
            return (
                <span className="flex h-10 items-end gap-2 rounded-sm bg-line-2 px-2 pb-1.5" data-wiki-template-sketch={template}>
                    <span className="flex flex-1 flex-col gap-1.5"><span className={`${BAR} w-4/5`} /><span className={`${LINE} w-full`} /></span>
                    <span className="block h-8 w-6 rounded-sm bg-line-strong" />
                </span>
            );
        case 'reference':
            return (
                <span className="grid h-10 grid-cols-[2fr_1fr_1fr] content-center gap-1.5" data-wiki-template-sketch={template}>
                    {Array.from({ length: 9 }, (_, i) => <span key={i} className={`block h-1.5 rounded-sm ${i < 3 ? 'bg-line-strong' : 'bg-line-strong/50'}`} />)}
                </span>
            );
        case 'onboarding':
            return (
                <span className={frame} data-wiki-template-sketch={template}>
                    {['bg-ok', 'bg-accent', 'border border-line-strong'].map((dot, i) => (
                        <span key={dot} className="flex items-center gap-2">
                            <span className={`block size-2 flex-none rounded-full ${dot}`} />
                            <span className={`block h-1.5 flex-1 rounded-full ${i === 2 ? 'bg-line-strong/50' : 'bg-line-strong'}`} />
                        </span>
                    ))}
                </span>
            );
        default:
            return (
                <span className={frame} data-wiki-template-sketch={template}>
                    <span className={`${BAR} w-1/2`} />
                    <span className={`${LINE} w-full`} />
                    <span className={`${LINE} w-3/4`} />
                </span>
            );
    }
}

export default function WikiNewPage({ start, allPages, onCreate, onCancel }: WikiNewPageProps) {
    const [template, setTemplate] = useState<WikiTemplate>('plain');
    const [title, setTitle] = useState(start.words ?? '');
    const [settings, setSettings] = useState<WikiSettingsValue>({
        template: 'plain', summary: '', coverImageUrl: null, facts: [], doctrineStatus: null, readingMinutes: '',
        classificationLevel: 0, markerIds: [], parentPageId: start.parentId, menuStructureLocked: false,
    });
    const [error, setError] = useState<string | null>(null);
    const missingTitle = error === 'title';

    const create = async (content: unknown) => {
        if (!title.trim()) {
            setError('title');
            return;
        }
        setError(null);
        try {
            await onCreate({
                title: title.trim(),
                content,
                template,
                parentPageId: settings.parentPageId,
                classificationLevel: settings.classificationLevel,
                markerIds: settings.markerIds,
                ...(start.words ? { fromWanted: start.words } : {}),
            });
        } catch (e) {
            setError(`Couldn't create the page: ${e instanceof Error && e.message ? e.message : 'something went wrong'}`);
        }
    };

    return (
        <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8" data-wiki-new-page="">
            <div className={`flex ${WIKI_READ_COLUMN} flex-col gap-5 ${WIKI_WIDE_CENTRE}`} data-wiki-column="">
                <div className="flex items-center gap-3 border-b border-line-2 pb-4">
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label="Back" icon={<i className="fa-solid fa-arrow-left" aria-hidden="true" />} onClick={onCancel} />
                    <div className="min-w-0">
                        <h2 className="m-0 text-[20px] font-bold text-ink md:text-[22px]">New page</h2>
                        <p className="m-0 mt-0.5 text-[12.5px] text-mute">The template changes the frame above the words, never the words.</p>
                    </div>
                </div>

                <ChoiceCard<WikiTemplate>
                    name="wiki-new-template"
                    legend="What kind of page is it?"
                    options={WIKI_TEMPLATE_CHOICES.map((t) => ({ value: t.value, title: t.title, sentence: t.sentence, consequence: t.consequence, icon: t.icon, art: <TemplateSketch template={t.value} /> }))}
                    value={template}
                    onChange={setTemplate}
                    columns={3}
                />

                <Field label="Title" required error={missingTitle ? 'A page needs a title.' : undefined}>
                    <TextInput value={title} maxLength={200} placeholder="Search and rescue SOP" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value)} />
                </Field>

                <WikiPageSettings mode="new" value={settings} onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))} allPages={allPages} />

                {error && !missingTitle && <p role="alert" className="m-0 text-[13px] text-risk">{error}</p>}

                <WikiEditor profile="wikiPage" uploadFeature="wiki" linkPages={allPages} content={EMPTY_CONTENT} editable onSave={create} onCancel={onCancel} />
            </div>
        </div>
    );
}
