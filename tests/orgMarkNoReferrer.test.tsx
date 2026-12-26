import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { OrgLogo, OrgBanner } from '../components/views/alliances/shared/OrgMark';

// Another org's logo and banner send it no page address (the viewer's org) when drawn.
describe('OrgLogo and OrgBanner draw with no referrer', () => {
    it('each image carries referrerPolicy no-referrer', () => {
        const src = 'https://proj.supabase.co/storage/v1/object/public/org-public-media/org/x/branding/a.png';
        const { container } = render(<><OrgLogo name="Alpha Wing" src={src} /><OrgBanner src={src} /></>);
        const imgs = [...container.querySelectorAll('img')];
        expect(imgs).toHaveLength(2);
        for (const img of imgs) expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    });
});
