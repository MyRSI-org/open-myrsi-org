import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React, { useState } from 'react';

/**
 * The award icon picker's image is the kit ImageField (common/ImageInput is gone), and its two text boxes are the kit
 * TextInput. The value is still one string for the award's single image column, '' when cleared.
 */

const h = vi.hoisted(() => ({
    upload: vi.fn<(file: File | Blob, feature: string) => Promise<{ url: string | null; key: string; visibility: 'public' | 'private' }>>(),
}));
vi.mock('../services/apiService', () => ({ default: { uploadOrgMedia: h.upload } }));

const AwardIconInput = (await import('../components/common/AwardIconInput')).default;

function Host({ startMode, feature, onUrl }: { startMode: 'fa' | 'url'; feature?: 'certification'; onUrl?: (v: string) => void }) {
    const [mode, setMode] = useState<'fa' | 'url'>(startMode);
    const [icon, setIcon] = useState('fa-solid fa-star');
    const [imageUrl, setImageUrl] = useState('');
    return (
        <AwardIconInput icon={icon} onIconChange={setIcon} imageUrl={imageUrl} onImageUrlChange={(v) => { setImageUrl(v); onUrl?.(v); }}
            mode={mode} onModeChange={setMode} fallbackIcon="fa-solid fa-certificate" feature={feature} />
    );
}

beforeEach(() => {
    h.upload.mockReset();
    h.upload.mockResolvedValue({ url: 'https://cdn.example/org/award.webp', key: 'org/award.webp', visibility: 'public' });
});

describe('AwardIconInput on the kit', () => {
    it('with an upload path the image is the kit ImageField: its label names the drop zone, the upload lands as one string, Remove gives back an empty one', async () => {
        const onUrl = vi.fn();
        const { container } = render(<Host startMode="url" feature="certification" onUrl={onUrl} />);
        const zone = screen.getByLabelText('Image');
        expect(zone.tagName).toBe('BUTTON');
        expect(zone).toHaveAttribute('data-testid', 'image-field-zone');
        // The kit zone is the picture: no second preview tile beside it (its fallback glyph, then its copy of the image).
        expect(container.querySelector('.fa-certificate')).toBeNull();
        fireEvent.change(screen.getByTestId('image-field-file'), { target: { files: [new File([new Uint8Array(64)], 'a.png', { type: 'image/png' })] } });
        await waitFor(() => expect(onUrl).toHaveBeenLastCalledWith('https://cdn.example/org/award.webp'));
        expect(h.upload).toHaveBeenCalledWith(expect.any(File), 'certification');
        expect(screen.getByLabelText('Image').querySelector('img')).toHaveAttribute('src', 'https://cdn.example/org/award.webp');
        expect(container.querySelectorAll('img')).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        expect(onUrl).toHaveBeenLastCalledWith('');
    });

    it('the icon class and the plain address are kit text inputs, and the side preview stays for them', () => {
        const { unmount } = render(<Host startMode="fa" />);
        const iconBox = screen.getByRole('textbox', { name: 'Font Awesome icon class' });
        expect(iconBox.className).toContain('py-[11px]');
        fireEvent.change(iconBox, { target: { value: 'fa-solid fa-user-astronaut' } });
        expect(iconBox).toHaveValue('fa-solid fa-user-astronaut');
        expect(document.querySelector('i.fa-user-astronaut')).not.toBeNull();
        unmount();
        render(<Host startMode="url" />);
        const urlBox = screen.getByRole('textbox', { name: 'Image URL' });
        expect(urlBox).toHaveAttribute('type', 'url');
        expect(urlBox.className).toContain('py-[11px]');
        expect(screen.queryByTestId('image-field-zone')).toBeNull();
    });
});
