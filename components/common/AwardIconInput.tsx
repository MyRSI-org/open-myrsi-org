import React from 'react';
import AwardIcon from './AwardIcon';
import { isSafeImageUrl } from '../../lib/imageUrl';
import type { OrgMediaFeature } from '../../lib/orgMediaTypes';
import { TextInput } from '../shared/ui/surface/Field';
import ImageField from '../shared/ui/surface/ImageField';
import { cx } from '../shared/ui/surface/cx';

interface AwardIconInputProps {
    icon: string;
    onIconChange: (v: string) => void;
    imageUrl: string;
    onImageUrlChange: (v: string) => void;
    mode: 'fa' | 'url';
    onModeChange: (m: 'fa' | 'url') => void;
    fallbackIcon: string;
    accentClass?: string;
    disabled?: boolean;
    iconPlaceholder?: string;
    /** When set, URL mode gains a native Upload option (posts to /api/org/upload?for=<feature>). */
    feature?: OrgMediaFeature;
}

const MODE_BUTTON = 'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] transition-colors duration-150 disabled:opacity-50 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const MODE_ON = 'border-accent-line bg-accent-soft text-accent';
const MODE_OFF = 'border-line bg-ghost text-mute hover:text-ink';

/**
 * Shared input block for picking either a Font Awesome class OR a user-supplied
 * image URL. Used in SpecializationModal / CertificationModal / CommendationModal.
 * Hides the inactive field so the user commits to one source.
 */
const AwardIconInput: React.FC<AwardIconInputProps> = ({
    icon, onIconChange,
    imageUrl, onImageUrlChange,
    mode, onModeChange,
    fallbackIcon,
    accentClass = 'text-accent',
    disabled,
    iconPlaceholder = 'e.g. fa-solid fa-star',
    feature,
}) => {
    const urlValid = !imageUrl.trim() || isSafeImageUrl(imageUrl);
    // With an upload path the kit ImageField draws the picture in its own zone, so the side tile is left out.
    const imageField = mode === 'url' && Boolean(feature);

    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => onModeChange('fa')}
                    aria-pressed={mode === 'fa'}
                    className={cx(MODE_BUTTON, mode === 'fa' ? MODE_ON : MODE_OFF)}
                    disabled={disabled}
                >
                    <i className="fa-solid fa-icons" aria-hidden="true" />Font Awesome
                </button>
                <button
                    type="button"
                    onClick={() => onModeChange('url')}
                    aria-pressed={mode === 'url'}
                    className={cx(MODE_BUTTON, mode === 'url' ? MODE_ON : MODE_OFF)}
                    disabled={disabled}
                >
                    <i className="fa-solid fa-image" aria-hidden="true" />Image URL
                </button>
            </div>

            <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                    {mode === 'fa' ? (
                        <TextInput
                            type="text"
                            value={icon}
                            onChange={(e) => onIconChange(e.target.value)}
                            placeholder={iconPlaceholder}
                            aria-label="Font Awesome icon class"
                            className="font-mono"
                            autoComplete="off"
                            disabled={disabled}
                        />
                    ) : (
                        <>
                            {feature ? (
                                <ImageField
                                    label="Image"
                                    feature={feature}
                                    preview="square"
                                    value={imageUrl}
                                    onChange={(v) => onImageUrlChange(v ?? '')}
                                    disabled={disabled}
                                />
                            ) : (
                                <TextInput
                                    type="url"
                                    inputMode="url"
                                    autoComplete="off"
                                    value={imageUrl}
                                    onChange={(e) => onImageUrlChange(e.target.value)}
                                    placeholder="https://cdn.example.com/award.png"
                                    aria-label="Image URL"
                                    disabled={disabled}
                                />
                            )}
                            {imageUrl.trim() && !urlValid && (
                                <p className="mt-1.5 flex items-start gap-1.5 text-[12px] text-risk" role="alert">
                                    <i className="fa-solid fa-triangle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                                    URL must be https and end in .png, .jpg, .jpeg, .gif, .webp, or .avif. Colours are not tinted on uploaded images.
                                </p>
                            )}
                            {imageUrl.trim() && urlValid && (
                                <p className="mt-1.5 text-[12px] text-mute">Image colours are not tinted by the UI.</p>
                            )}
                        </>
                    )}
                </div>
                {!imageField && (
                    <div className="flex size-12 flex-none items-center justify-center overflow-hidden rounded-lg border border-line bg-well">
                        <AwardIcon
                            imageUrl={mode === 'url' ? imageUrl : undefined}
                            icon={mode === 'fa' ? icon : undefined}
                            fallbackIcon={fallbackIcon}
                            className={`${accentClass} text-xl max-w-full max-h-full`}
                            alt="preview"
                        />
                    </div>
                )}
            </div>
        </div>
    );
};

export default AwardIconInput;
