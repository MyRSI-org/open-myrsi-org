import { describe, it, expect } from 'vitest';
import { crossOrgImageUrl } from '../lib/crossOrgImage';

// An image one org shows another org's members (the Alliances face, the /orgs cards, an ally on an operation, a page
// shared with a partner) is drawn only when it is the owning org's own object in our public bucket, on this deployment's
// storage host. A host the org chose would learn the address, browser and org of every viewer.

const STORAGE = 'https://proj.supabase.co';
const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const own = (org: string, rest = 'branding/logo.png') => `${STORAGE}/storage/v1/object/public/org-public-media/org/${org}/${rest}`;

describe('crossOrgImageUrl', () => {
    it('keeps the owning org\'s own public-bucket object on our storage host', () => {
        expect(crossOrgImageUrl(A, own(A), STORAGE)).toBe(own(A));
        expect(crossOrgImageUrl(A.toUpperCase(), own(A), STORAGE)).toBe(own(A));
    });

    it('drops any host the org chose, however it is dressed', () => {
        for (const raw of [
            'https://tracker.example/a.png',
            'https://cdn.example.com/org-public-media/a.png',
            own(A).replace('proj.supabase.co', 'proj.supabase.co.evil.example'),
            own(A).replace('proj.supabase.co', 'evil.example'),
            own(A).replace('https://proj.supabase.co', 'https://proj.supabase.co:8443'),
            own(A).replace('https://', 'https://user:pw@'),
            own(A).replace('https://', 'http://'),
        ]) expect(crossOrgImageUrl(A, raw, STORAGE), raw).toBeNull();
    });

    it('drops another org\'s object, a private object, a traversal, an encoded separator, a query or a fragment', () => {
        for (const raw of [
            own(B),
            `${STORAGE}/storage/v1/object/sign/org-media/org/${A}/wiki/a.png?token=t`,
            `${STORAGE}/storage/v1/object/public/org-media/org/${A}/wiki/a.png`,
            own(A, `../${B}/branding/logo.png`),
            own(A, `x%2f..%2f${B}/logo.png`),
            own(A, 'x%5clogo.png'),
            own(A, '%2e%2e/logo.png'),
            `${own(A)}?track=1`,
            `${own(A)}#x`,
            `org/${A}/branding/logo.png`,
        ]) expect(crossOrgImageUrl(A, raw, STORAGE), raw).toBeNull();
    });

    it('draws nothing without a storage host, an https one, or an owner id', () => {
        expect(crossOrgImageUrl(A, own(A), undefined)).toBeNull();
        expect(crossOrgImageUrl(A, own(A), 'http://proj.supabase.co')).toBeNull();
        expect(crossOrgImageUrl(A, own(A), 'not a url')).toBeNull();
        expect(crossOrgImageUrl('not-an-org', own(A), STORAGE)).toBeNull();
        expect(crossOrgImageUrl(null, own(A), STORAGE)).toBeNull();
        expect(crossOrgImageUrl(A, null, STORAGE)).toBeNull();
        expect(crossOrgImageUrl(A, 'javascript:alert(1)', STORAGE)).toBeNull();
    });
});
