import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import RankInsignia, { RankCell, type RankInsigniaSize } from '../components/shared/ui/surface/RankInsignia';

// A rank's insignia, drawn one way everywhere: the org's upload whole, in a slot held at a fixed size, and never a broken
// image.
const STARS = 'https://art.example.org/org/1/rank/stars.webp';
const CREST = 'https://art.example.org/org/1/rank/crest.webp';
const slot = () => document.querySelector('[data-rank-insignia]') as HTMLElement | null;

afterEach(cleanup);

describe('the image', () => {
    it('is drawn whole, with no referrer sent, and says nothing beside the rank\'s name', () => {
        render(<RankInsignia src={STARS} size="sm" />);
        const img = slot()?.querySelector('img') as HTMLImageElement;
        expect(img).toHaveAttribute('src', STARS);
        expect(img).toHaveClass('object-contain');
        expect(img).toHaveAttribute('referrerpolicy', 'no-referrer');
        // The hairline that keeps dark art readable on the dark ground and white art on the light.
        expect(img.className).toMatch(/\[filter:drop-shadow\([^\]]*--sf-ink/);
        expect(img).toHaveAttribute('alt', '');
        expect(slot()).toHaveAttribute('aria-hidden', 'true');
    });

    it('is centred in its slot, or begins at the text\'s edge where it leads a line', () => {
        const { rerender } = render(<RankInsignia src={CREST} size="md" />);
        expect(slot()).toHaveClass('justify-center');
        expect(slot()?.querySelector('img')).not.toHaveClass('object-left');
        rerender(<RankInsignia src={CREST} size="md" align="start" />);
        expect(slot()).toHaveClass('justify-start');
        expect(slot()?.querySelector('img')).toHaveClass('object-left');
    });

    it('is named where it stands alone', () => {
        render(<RankInsignia src={STARS} size="lg" label="Captain insignia" />);
        expect(screen.getByRole('img', { name: 'Captain insignia' })).toHaveAttribute('src', STARS);
        expect(slot()).not.toHaveAttribute('aria-hidden');
    });

    it('takes every address the server keeps, the default insignia among them', () => {
        render(<RankInsignia src="/media/rank-2.png" size="sm" />);
        expect(slot()?.querySelector('img')).toHaveAttribute('src', '/media/rank-2.png');
    });

    it('holds a slot of a set size, wider than it is tall, with or without the image', () => {
        const wide: Record<RankInsigniaSize, [number, number]> = { xs: [18, 24], sm: [22, 28], md: [28, 40], lg: [40, 56] };
        for (const [size, [h, w]] of Object.entries(wide) as Array<[RankInsigniaSize, [number, number]]>) {
            const px = (n: number) => [`${n / 4}`, `[${n}px]`];
            render(<RankInsignia src={STARS} size={size} fallback={<i />} />);
            const held = slot()?.className;
            expect(px(h).some((x) => slot()?.classList.contains(`h-${x}`)), `${size} height`).toBe(true);
            expect(px(w).some((x) => slot()?.classList.contains(`w-${x}`)), `${size} width`).toBe(true);
            fireEvent.error(slot()?.querySelector('img') as HTMLImageElement);
            expect(slot()?.className).toBe(held);
            cleanup();
        }
    });
});

describe('no image to draw', () => {
    it('draws nothing for an empty address, or one the server would not keep', () => {
        for (const src of [null, undefined, '', 'http://art.example.org/a.png', 'javascript:alert(1)', 'https://art.example.org/a.svg']) {
            render(<RankInsignia src={src} size="sm" />);
            expect(document.body.querySelector('img, [data-rank-insignia]'), String(src)).toBeNull();
            cleanup();
        }
    });

    it('draws the fallback in its place where one is given', () => {
        render(<RankInsignia src={null} size="md" fallback={<i data-testid="glyph" />} />);
        expect(slot()).toHaveAttribute('data-rank-insignia', 'none');
        expect(screen.getByTestId('glyph')).toBeInTheDocument();
    });

    it('an image that will not load goes, never drawn broken; the next upload is tried afresh', () => {
        const { rerender } = render(<RankInsignia src={STARS} size="sm" />);
        fireEvent.error(document.querySelector('img') as HTMLImageElement);
        expect(document.querySelector('img')).toBeNull();
        expect(slot()).toBeNull();
        rerender(<RankInsignia src={CREST} size="sm" />);
        expect(document.querySelector('img')).toHaveAttribute('src', CREST);
    });
});

describe('a rank in a column of its own', () => {
    it('draws the insignia, then the name', () => {
        render(<RankCell rank={{ name: 'Lieutenant', iconUrl: STARS }} />);
        expect(slot()?.querySelector('img')).toHaveAttribute('src', STARS);
        expect(slot()?.nextElementSibling).toHaveTextContent('Lieutenant');
    });

    it('gives the name the column first: no insignia in a narrow one, and a long name takes the only line in view', () => {
        render(<RankCell rank={{ name: 'Lieutenant Commander', iconUrl: STARS }} />);
        const name = screen.getByText('Lieutenant Commander');
        // The name may take the whole width, on a line below the insignia, in a box one line high that shows its last line.
        expect(name).toHaveClass('max-w-full', 'truncate');
        expect(name.parentElement).toHaveClass('h-lh', 'flex-wrap', 'content-end', 'overflow-y-clip');
        expect(slot()).toHaveClass('@max-[7rem]/rank:hidden');
        expect(name.parentElement?.parentElement).toHaveClass('@container/rank');
    });
});
