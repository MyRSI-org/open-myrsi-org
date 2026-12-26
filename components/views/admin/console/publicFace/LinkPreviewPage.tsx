import React, { useMemo, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { refusalText } from '../../../../../lib/voiceDock';
import { normalizeHexColor } from '../../../../../lib/color';
import { aboutPlainOf, identityOf, sharePreviewOf } from '../../../../../lib/brandIdentity';
import { ActionButton, Chip, Field, ImageField, TextArea, TextInput } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../registry/types';
import LivePreview from './LivePreview';
import { PAGE_EXPLAINER, metadataOf, metadataPayload, metadataProblems, themeOf, type MetadataDraft } from './identityModel';
import { SaveRow, WithPreview } from './SectionParts';
import { useSectionDraft } from './useSectionDraft';

/**
 * Branding › Link preview (was Site Metadata, then Identity & theme's Metadata section): how a shared link to the org's
 * page looks, and the icons browsers and phones show. Its one Save is `admin:update_opengraph_config`
 * (admin:config:metadata). The preview opens on the link card, drawn through the ONE fallback chain the server follows: an
 * empty title is the name, an empty description the start of the About while the page is public (else the tagline), an
 * empty picture the banner while the page is public.
 */
const CACHE_CHECKERS: ReadonlyArray<{ label: string; href: string }> = [
    { label: 'X card validator', href: 'https://cards-dev.twitter.com/validator' },
    { label: 'LinkedIn inspector', href: 'https://www.linkedin.com/post-inspector/' },
    { label: 'Meta debugger', href: 'https://developers.facebook.com/tools/debug/' },
];

export default function LinkPreviewPage({ page }: ConsolePageRenderProps) {
    const { openGraphConfig, updateOpenGraphConfig, brandingConfig, themeConfig, publicPageConfig } = useConfig();
    const d = useSectionDraft(useMemo(() => metadataOf(openGraphConfig), [openGraphConfig]), 'public.preview');
    const theme = useMemo(() => themeOf(themeConfig), [themeConfig]);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const problems = metadataProblems(d.draft, d.changed);

    const save = async () => {
        setSaving(true);
        setFailed(null);
        setSaved(false);
        try {
            await updateOpenGraphConfig(metadataPayload(openGraphConfig, d.draft));
            d.settle();
            setSaved(true);
        } catch (e) {
            setFailed(refusalText(e, 'Nothing changed. Try again in a moment.'));
        } finally {
            setSaving(false);
        }
    };
    const edit = <K extends keyof MetadataDraft>(k: K, v: MetadataDraft[K]) => { d.set(k, v); setSaved(false); };
    const swatch = normalizeHexColor(d.draft.themeColor);
    const published = publicPageConfig?.enabled === true;
    const share = useMemo(() => {
        const id = identityOf(brandingConfig, publicPageConfig);
        return sharePreviewOf({
            og: { title: d.draft.title.trim(), description: d.draft.description.trim(), imageUrl: d.draft.imageUrl.trim() },
            identity: { name: id.name, motto: id.motto, heroImageUrl: id.heroImageUrl, aboutPlain: aboutPlainOf(id.about) },
            published,
            platformImage: '',
        });
    }, [brandingConfig, publicPageConfig, published, d.draft.title, d.draft.description, d.draft.imageUrl]);

    return (
        <ConsolePage page={page} explainer={PAGE_EXPLAINER['public.preview']}>
        <WithPreview
            preview={(
                <LivePreview
                    views={['card', 'tab']}
                    theme={theme}
                    org={{ name: typeof brandingConfig?.name === 'string' ? brandingConfig.name : '', iconUrl: typeof brandingConfig?.iconUrl === 'string' ? brandingConfig.iconUrl : '' }}
                    publicPage={{ motto: '', heroImageUrl: '', enabled: publicPageConfig?.enabled === true }}
                    link={{ ...d.draft, title: share.title, description: share.description, imageUrl: share.image }}
                />
            )}
        >
        <div className="flex flex-col gap-5" data-testid="page-preview">
            <Field label="Page title" hint="The bold line of a shared link, and the browser tab’s name. Empty: your name.">
                <TextInput type="text" autoComplete="off" placeholder="Your name" value={d.draft.title} onChange={(e) => edit('title', e.target.value)} />
            </Field>
            <Field label="Description" hint="The line under it. Search engines show it too. Empty: the start of your About while the page is public, else your tagline.">
                <TextArea value={d.draft.description} onChange={(e) => edit('description', e.target.value)} rows={3} />
            </Field>
            {/* What the tab's Fix is about, said where it is fixed: no picture of its own and none to fall back on. */}
            {share.image === '' && (
                <p className="-mb-2 flex flex-wrap items-center gap-2 text-[12.5px] leading-[1.5] text-warn" data-testid="preview-image-fix">
                    <Chip tone="warn" size="sm">Fix</Chip>
                    <span>No picture yet: a shared link shows the words alone.</span>
                </p>
            )}
            <ImageField
                label="Social preview image"
                feature="site-metadata"
                preview="landscape"
                dropLabel="Drop an image · 1200×630"
                value={d.draft.imageUrl}
                onChange={(url) => edit('imageUrl', url ?? '')}
                hint={problems.imageUrl ?? 'The picture a shared link carries. Empty: your banner while the page is public.'}
            />
            <Field label="Browser colour" error={problems.themeColor} hint="Tints the browser bar on phones. Empty leaves it alone.">
                <div className="flex items-center gap-2.5 sm:max-w-[260px]">
                    {/* The colour itself, as data from the field (never a literal); none set reads as a struck-through swatch. */}
                    <span aria-hidden="true" className="flex size-9 flex-none items-center justify-center rounded-lg border border-line-strong bg-well" style={swatch ? { background: swatch } : undefined} data-testid="browser-colour-swatch">
                        {!swatch && <i className="fa-solid fa-slash text-[12px] text-faint" />}
                    </span>
                    <TextInput type="text" autoComplete="off" spellCheck={false} maxLength={7} placeholder="None" value={d.draft.themeColor} onChange={(e) => edit('themeColor', e.target.value)} className="font-mono text-[12px]" />
                </div>
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <ImageField
                    label="Browser tab icon"
                    feature="site-metadata"
                    preview="square"
                    dropLabel="Drop an icon"
                    value={d.draft.faviconUrl}
                    onChange={(url) => edit('faviconUrl', url ?? '')}
                    hint={problems.faviconUrl ?? '32 or 64 pixels square.'}
                />
                <ImageField
                    label="Phone home-screen icon"
                    feature="site-metadata"
                    preview="square"
                    dropLabel="Drop an icon"
                    value={d.draft.pwaIconUrl}
                    onChange={(url) => edit('pwaIconUrl', url ?? '')}
                    hint={problems.pwaIconUrl ?? '512 pixels square, for “Add to Home Screen”.'}
                />
            </div>
            <div className="rounded-[11px] border border-line bg-panel-2 px-4 py-3" data-testid="metadata-cache-note">
                <p className="text-[12.5px] leading-[1.55] text-ink-2 text-pretty">
                    Discord and the other sites keep a link’s old preview for a while. The app uses the new one at once; theirs changes when they look again, which these force:
                </p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                    {CACHE_CHECKERS.map((c) => (
                        <ActionButton
                            key={c.href}
                            variant="link"
                            size="sm"
                            href={c.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="max-md:min-h-11"
                            trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[9px]" aria-hidden="true" />}
                        >
                            {c.label}
                        </ActionButton>
                    ))}
                </div>
            </div>
            <SaveRow
                count={d.changed.size}
                saving={saving}
                saved={saved}
                blocked={Object.keys(problems).length > 0}
                label="Save link preview"
                onSave={() => { void save(); }}
                onDiscard={() => { d.discard(); setFailed(null); }}
                failedTitle="The link preview did not save."
                failed={failed}
            />
        </div>
        </WithPreview>
        </ConsolePage>
    );
}
