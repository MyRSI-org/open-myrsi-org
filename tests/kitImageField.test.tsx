import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React, { useState } from 'react';

/**
 * A Field whose control is a drop zone in Upload and a url TextInput in Paste URL;
 * uploads go through apiService.uploadOrgMedia and the type refusal is said before the
 * bytes leave.
 */

const h = vi.hoisted(() => ({
    upload: vi.fn<(file: File | Blob, feature: string) => Promise<{ url: string | null; key: string; visibility: 'public' | 'private' }>>(),
}));

vi.mock('../services/apiService', () => ({
    default: { uploadOrgMedia: h.upload },
}));

const ImageField = (await import('../components/shared/ui/surface/ImageField')).default;

const png = (name = 'icon.png', bytes = 1024, type = 'image/png') =>
    new File([new Uint8Array(bytes)], name, { type });

const classesOf = (el: Element | null | undefined): string[] => (el?.className ?? '').split(/\s+/).filter(Boolean);
const zone = () => screen.getByTestId('image-field-zone');
const fileInput = () => screen.getByTestId('image-field-file') as HTMLInputElement;
const sourceRadios = (label: string) => within(screen.getByRole('radiogroup', { name: `${label} source` })).getAllByRole('radio');
const pasteUrl = (label: string) => fireEvent.click(sourceRadios(label)[1]);

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|(?:^|[^a-z0-9])(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]50|[1-9]00)\b|-(?:white|black)\b|rgba?\(|oklch\(/i;

/** Controlled host: the field owns no value, so the tests drive it as a caller would. */
function Host({ initial = null, onChange, ...props }: {
    initial?: string | null;
    onChange?: (v: string | null) => void;
    label?: string;
    preview?: 'square' | 'landscape';
    dropLabel?: string;
    id?: string;
    disabled?: boolean;
    feature?: 'branding' | 'public-page';
}) {
    const [value, setValue] = useState<string | null>(initial);
    const { label = 'Banner', feature = 'public-page', ...rest } = props;
    return (
        <ImageField
            label={label}
            feature={feature}
            value={value}
            onChange={(v) => { setValue(v); onChange?.(v); }}
            {...rest}
        />
    );
}

beforeEach(() => {
    h.upload.mockReset();
    h.upload.mockResolvedValue({ url: 'https://cdn.example/org/x.webp', key: 'org/x.webp', visibility: 'public' });
});

describe('ImageField — the Field association', () => {
    it('in Upload the label names the drop-zone button and a pinned id lands on it', () => {
        render(<Host label="Icon" id="org-icon" />);
        const control = screen.getByLabelText('Icon');
        expect(control.tagName).toBe('BUTTON');
        expect(control).toHaveAttribute('id', 'org-icon');
        expect(control).toBe(zone());
        expect(control).toHaveAttribute('type', 'button');
    });

    it('in Paste URL the label names the url input instead, on the same id', () => {
        render(<Host label="Icon" id="org-icon" />);
        pasteUrl('Icon');
        const control = screen.getByLabelText('Icon');
        expect(control.tagName).toBe('INPUT');
        expect(control).toHaveAttribute('id', 'org-icon');
        expect(control).toHaveAttribute('type', 'url');
        expect(control).toHaveAttribute('inputmode', 'url');
        expect(control).toHaveAttribute('autocomplete', 'off');
        // The zone stays as a preview but is no longer the control.
        expect(zone().tagName).toBe('DIV');
    });

    it('without a pinned id the Field still hands the zone a generated one', () => {
        render(<Host label="Banner" />);
        const control = screen.getByLabelText('Banner');
        expect(control).toBe(zone());
        expect(control.getAttribute('id')).toBeTruthy();
    });

    it('the hint is linked through aria-describedby and the mode toggle is a named radiogroup', () => {
        render(
            <ImageField label="Banner" feature="public-page" value={null} onChange={() => {}} hint="A wide image, 1600×420 or larger." />,
        );
        const control = screen.getByLabelText('Banner');
        const described = control.getAttribute('aria-describedby');
        expect(described).toBeTruthy();
        expect(document.getElementById(described as string)?.textContent).toBe('A wide image, 1600×420 or larger.');
        expect(sourceRadios('Banner').map((r) => r.textContent)).toEqual(['Upload', 'Paste URL']);
    });
});

describe('ImageField — the upload path', () => {
    it('clicking the zone opens the hidden picker, which accepts the five raster types', () => {
        render(<Host label="Icon" feature="branding" />);
        const input = fileInput();
        expect(input).toHaveAttribute('type', 'file');
        expect(input).toHaveAttribute('accept', 'image/png,image/jpeg,image/webp,image/gif,image/avif');
        expect(input).toHaveAttribute('aria-hidden', 'true');
        expect(classesOf(input)).toContain('hidden');
        const click = vi.spyOn(input, 'click');
        fireEvent.click(zone());
        expect(click).toHaveBeenCalledTimes(1);
    });

    it('a picked file uploads under the feature and onChange gets the url', async () => {
        const onChange = vi.fn();
        render(<Host label="Icon" feature="branding" onChange={onChange} />);
        const file = png();
        fireEvent.change(fileInput(), { target: { files: [file] } });
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('https://cdn.example/org/x.webp'));
        expect(h.upload).toHaveBeenCalledTimes(1);
        expect(h.upload).toHaveBeenCalledWith(file, 'branding');
        // The value shows in the zone as the preview, with REPLACE over it.
        const img = zone().querySelector('img');
        expect(img).toHaveAttribute('src', 'https://cdn.example/org/x.webp');
        expect(img).toHaveAttribute('alt', '');
        expect(within(zone()).getByText('Replace')).toBeInTheDocument();
    });

    it('falls back to the key when the response carries no url', async () => {
        h.upload.mockResolvedValueOnce({ url: null, key: 'org/private.webp', visibility: 'private' });
        const onChange = vi.fn();
        render(<Host label="Cover" feature="branding" onChange={onChange} />);
        fireEvent.change(fileInput(), { target: { files: [png()] } });
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('org/private.webp'));
    });

    it('a file over the server\'s limit: its words are announced, aria-invalid on the control, nothing changed', async () => {
        h.upload.mockRejectedValueOnce(new Error('That image is over 5 MB. Shrink it and try again.'));
        const onChange = vi.fn();
        render(<Host label="Icon" feature="branding" onChange={onChange} />);
        fireEvent.change(fileInput(), { target: { files: [png('huge.png', 5 * 1024 * 1024 + 1)] } });
        expect((await screen.findByRole('alert')).textContent).toContain('over 5 MB');
        expect(screen.getByLabelText('Icon')).toHaveAttribute('aria-invalid', 'true');
        expect(onChange).not.toHaveBeenCalled();
    });

    it('an ordinary picture of 3 MB is sent', async () => {
        render(<Host label="Icon" feature="branding" />);
        fireEvent.change(fileInput(), { target: { files: [png('edge.png', 3 * 1024 * 1024)] } });
        await waitFor(() => expect(h.upload).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('refuses a type the server would 415, without uploading', () => {
        render(<Host label="Icon" feature="branding" />);
        fireEvent.change(fileInput(), { target: { files: [png('vector.svg', 100, 'image/svg+xml')] } });
        expect(screen.getByRole('alert').textContent).toContain('PNG, JPEG, WEBP, GIF or AVIF');
        expect(h.upload).not.toHaveBeenCalled();
    });

    it('shows the server\'s message when the upload throws, and the next attempt clears it', async () => {
        h.upload.mockRejectedValueOnce(new Error('Storage limit reached for this org.'));
        render(<Host label="Icon" feature="branding" />);
        fireEvent.change(fileInput(), { target: { files: [png()] } });
        await screen.findByRole('alert');
        expect(screen.getByRole('alert').textContent).toContain('Storage limit reached for this org.');

        fireEvent.change(fileInput(), { target: { files: [png()] } });
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('says UPLOADING while the request is in flight and holds the zone busy', async () => {
        let settle: (v: { url: string | null; key: string; visibility: 'public' }) => void = () => {};
        h.upload.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
        render(<Host label="Icon" feature="branding" />);
        fireEvent.change(fileInput(), { target: { files: [png()] } });
        await waitFor(() => expect(zone()).toHaveAttribute('aria-busy', 'true'));
        expect(within(zone()).getByText('Uploading…')).toBeInTheDocument();
        expect(zone()).toBeDisabled();
        settle({ url: 'https://cdn.example/done.webp', key: 'k', visibility: 'public' });
        await waitFor(() => expect(zone()).not.toHaveAttribute('aria-busy'));
    });
});

describe('ImageField — drag and drop', () => {
    it('marks the zone while a drag is over it and uploads the dropped file', async () => {
        const onChange = vi.fn();
        render(<Host label="Banner" onChange={onChange} />);
        const file = png('banner.webp', 2048, 'image/webp');

        fireEvent.dragOver(zone(), { dataTransfer: { files: [file], types: ['Files'] } });
        expect(zone()).toHaveAttribute('data-dragging');
        expect(classesOf(zone())).toEqual(expect.arrayContaining(['border-accent', 'bg-accent-soft']));

        fireEvent.dragLeave(zone());
        expect(zone()).not.toHaveAttribute('data-dragging');

        fireEvent.dragOver(zone(), { dataTransfer: { files: [file], types: ['Files'] } });
        fireEvent.drop(zone(), { dataTransfer: { files: [file], types: ['Files'] } });
        expect(zone()).not.toHaveAttribute('data-dragging');
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('https://cdn.example/org/x.webp'));
        expect(h.upload).toHaveBeenCalledWith(file, 'public-page');
    });

    it('a drop still uploads in Paste URL mode — the zone stays a target', async () => {
        const onChange = vi.fn();
        render(<Host label="Banner" onChange={onChange} />);
        pasteUrl('Banner');
        fireEvent.drop(zone(), { dataTransfer: { files: [png()], types: ['Files'] } });
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('https://cdn.example/org/x.webp'));
    });

    it('a disabled field ignores a drop', () => {
        render(<Host label="Banner" disabled />);
        fireEvent.drop(zone(), { dataTransfer: { files: [png()], types: ['Files'] } });
        expect(h.upload).not.toHaveBeenCalled();
        expect(zone()).toBeDisabled();
    });
});

describe('ImageField — the URL path', () => {
    it('typing a url fires onChange with the string; emptying it fires null', () => {
        const onChange = vi.fn();
        render(<Host label="Banner" onChange={onChange} />);
        pasteUrl('Banner');
        const input = screen.getByLabelText('Banner');
        fireEvent.change(input, { target: { value: 'https://example.org/banner.png' } });
        expect(onChange).toHaveBeenLastCalledWith('https://example.org/banner.png');
        expect(input).toHaveValue('https://example.org/banner.png');
        fireEvent.change(input, { target: { value: '' } });
        expect(onChange).toHaveBeenLastCalledWith(null);
        expect(h.upload).not.toHaveBeenCalled();
    });

    it('the current value pre-fills the input and previews in the zone without the REPLACE strip', () => {
        render(<Host label="Banner" initial="https://example.org/have.png" />);
        pasteUrl('Banner');
        expect(screen.getByLabelText('Banner')).toHaveValue('https://example.org/have.png');
        expect(zone().querySelector('img')).toHaveAttribute('src', 'https://example.org/have.png');
        expect(within(zone()).queryByText('Replace')).toBeNull();
    });

    it('with onTextChange a typed address goes there as typed and onChange carries only an upload and Remove', async () => {
        const onChange = vi.fn();
        const onTextChange = vi.fn();
        function SelfSaving() {
            const [value, setValue] = useState<string | null>('https://example.org/old.png');
            return (
                <ImageField label="Cover" feature="academy" value={value}
                    onChange={(v) => { setValue(v); onChange(v); }} onTextChange={(v) => { setValue(v); onTextChange(v); }} />
            );
        }
        render(<SelfSaving />);
        pasteUrl('Cover');
        const input = screen.getByLabelText('Cover');
        fireEvent.change(input, { target: { value: 'https://example.org/new.png' } });
        fireEvent.change(input, { target: { value: '' } });
        expect(onTextChange.mock.calls).toEqual([['https://example.org/new.png'], ['']]);
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: 'https://example.org/back.png' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        expect(onChange).toHaveBeenLastCalledWith(null);
        fireEvent.click(sourceRadios('Cover')[0]);
        fireEvent.change(fileInput(), { target: { files: [png()] } });
        await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('https://cdn.example/org/x.webp'));
        expect(onTextChange).toHaveBeenCalledTimes(3);
    });
});

describe('ImageField — the preview and the REPLACE / REMOVE pair', () => {
    it('empty: the image glyph and the dropLabel word, no REMOVE', () => {
        render(<Host label="Banner" dropLabel="Drop an image · 1600×420" />);
        const glyph = zone().querySelector('i');
        expect(classesOf(glyph)).toEqual(expect.arrayContaining(['fa-regular', 'fa-image', 'text-dim']));
        expect(within(zone()).getByText('Drop an image · 1600×420')).toBeInTheDocument();
        expect(zone().querySelector('img')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    });

    it('defaults the empty word to "Drop an image"', () => {
        render(<Host label="Banner" />);
        expect(within(zone()).getByText('Drop an image')).toBeInTheDocument();
    });

    it('set: the image fills the zone, REPLACE reads inside it and REMOVE clears the value', () => {
        const onChange = vi.fn();
        render(<Host label="Icon" initial="https://example.org/icon.png" onChange={onChange} />);
        expect(zone().querySelector('img')).toHaveAttribute('src', 'https://example.org/icon.png');
        expect(classesOf(zone().querySelector('img'))).toContain('object-cover');
        expect(within(zone()).getByText('Replace')).toBeInTheDocument();
        expect(within(zone()).queryByText('Drop an image')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        expect(onChange).toHaveBeenCalledWith(null);
        expect(zone().querySelector('img')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    });

    it('a stored image that fails to load is never drawn broken: the empty picture stands in, REMOVE stays, a new value is tried', () => {
        render(<Host label="Logo" preview="square" dropLabel="Drop a logo" initial="https://cdn.example/attachments/1/2/expired.png" />);
        const dead = zone().querySelector('img') as HTMLImageElement;
        expect(dead).toHaveAttribute('src', 'https://cdn.example/attachments/1/2/expired.png');
        fireEvent.error(dead);
        expect(zone().querySelector('img')).toBeNull();
        expect(classesOf(zone().querySelector('i'))).toEqual(expect.arrayContaining(['fa-regular', 'fa-image']));
        expect(within(zone()).getByText('Drop a logo')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();

        pasteUrl('Logo');
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://cdn.example/org/new.png' } });
        expect(zone().querySelector('img')).toHaveAttribute('src', 'https://cdn.example/org/new.png');
    });

    it('square is the 88px tile beside its controls; landscape is the full-width 88px strip above them', () => {
        const { unmount } = render(<Host label="Icon" preview="square" />);
        expect(classesOf(zone())).toEqual(expect.arrayContaining(['size-[88px]', 'border-dashed', 'rounded-xl']));
        expect(classesOf(zone().parentElement)).toContain('flex-row');
        unmount();

        render(<Host label="Banner" preview="landscape" />);
        expect(classesOf(zone())).toEqual(expect.arrayContaining(['h-[88px]', 'w-full']));
        expect(classesOf(zone().parentElement)).toContain('flex-col');
    });

    it('landscape is the default shape', () => {
        render(<Host label="Banner" />);
        expect(classesOf(zone())).toContain('h-[88px]');
    });
});

describe('ImageField — paints with tokens only', () => {
    it('no colour literal in the rendered classes or inline styles, empty or set', () => {
        const { container, unmount } = render(<Host label="Banner" />);
        for (const el of Array.from(container.querySelectorAll('*'))) {
            expect(el.getAttribute('class') ?? '').not.toMatch(COLOUR_LITERAL);
            expect(el.getAttribute('style') ?? '').not.toMatch(COLOUR_LITERAL);
        }
        unmount();
        const set = render(<Host label="Banner" initial="https://example.org/have.png" />);
        for (const el of Array.from(set.container.querySelectorAll('*'))) {
            expect(el.getAttribute('class') ?? '').not.toMatch(COLOUR_LITERAL);
            expect(el.getAttribute('style') ?? '').not.toMatch(COLOUR_LITERAL);
        }
    });
});
