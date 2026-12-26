// @vitest-environment node
import { describe, it, expect } from 'vitest';

// =============================================================================
// The pure identity module (lib/brandIdentity.ts). Branding is the one home of the org's face; these are the rules every
// reader and writer shares: the identity read from the two blobs, the About made plain, the tags cleaned, the copy other
// orgs read, the page's links, a shared link's fallback, the clients' invite and where each field shows.
// =============================================================================

import {
    identityOf, aboutPlainOf, cleanTags, cleanTag, directoryCopyOf, pageLinksOf, sharePreviewOf, clientInviteOf,
    FIELD_AUDIENCES, AUDIENCES, IDENTITY_BOUNDS, copyDifferences, SHARE_DESCRIPTION_DEFAULT,
} from '../lib/brandIdentity';

const doc = (...paras: string[]) => JSON.stringify({
    type: 'doc',
    content: paras.map((t) => (t ? { type: 'paragraph', content: [{ type: 'text', text: t, marks: [{ type: 'bold' }] }] } : { type: 'paragraph' })),
});

describe('identityOf', () => {
    it('reads a wrong type in either blob as empty, never a throw', () => {
        for (const bad of [null, undefined, 'x', 7, [], true]) {
            const id = identityOf(bad, bad);
            expect(id).toEqual({
                name: '', iconUrl: '', heroImageUrl: '', motto: '', founded: null, tags: [], about: '', recruiting: null,
                discordUrl: '', rsiUrl: '', websiteUrl: '', links: [],
            });
        }
    });

    it('reads each field from its blob and drops what is out of shape', () => {
        const id = identityOf(
            { name: 'Crimson', iconUrl: 'https://img.example.org/i.png', dutyMode: 'shifts' },
            {
                heroImageUrl: 7, motto: 'We answer', founded: 2800, tags: ['Salvage', 3, null], blurb: 'Words',
                recruiting: 'Maybe', discordUrl: 'https://discord.gg/abc', links: [{ label: 'Site', url: 'https://a.example.org/' }, { label: 'No url' }],
            },
        );
        expect(id).toMatchObject({
            name: 'Crimson', iconUrl: 'https://img.example.org/i.png', heroImageUrl: '', motto: 'We answer', founded: null,
            tags: ['Salvage'], about: 'Words', recruiting: null, discordUrl: 'https://discord.gg/abc',
            links: [{ id: 'link-0', label: 'Site', url: 'https://a.example.org/' }],
        });
        expect(identityOf({}, { founded: 2950, recruiting: 'Selective' })).toMatchObject({ founded: 2950, recruiting: 'Selective' });
        expect(identityOf({}, { founded: 2950.5 }).founded).toBeNull();
    });
});

describe('aboutPlainOf', () => {
    it('gives a Tiptap document one block a line, marks dropped, spaces folded', () => {
        expect(aboutPlainOf(doc('We  fly   together', '', 'Since 2950'))).toBe('We fly together\n\nSince 2950');
    });

    it('reads a heading, a hard break and a list item', () => {
        const d = JSON.stringify({ type: 'doc', content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Who' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] },
            { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }] }] },
        ] });
        expect(aboutPlainOf(d)).toBe('Who\none\ntwo\nitem');
    });

    it('reads legacy text and markup as plain words, and nothing else as empty', () => {
        expect(aboutPlainOf('  Plain   words  ')).toBe('Plain words');
        expect(aboutPlainOf('<p>Old <b>page</b></p>')).not.toMatch(/[<>]/);
        expect(aboutPlainOf('<p>Old <b>page</b></p>')).toContain('Old');
        expect(aboutPlainOf(null)).toBe('');
        expect(aboutPlainOf(42)).toBe('');
        expect(aboutPlainOf('   ')).toBe('');
    });

    it('drops control characters', () => {
        expect(aboutPlainOf('a\u0001b\u007Fc')).toBe('abc');
    });
});

describe('cleanTags', () => {
    it('drops each refused character and every control', () => {
        expect(cleanTag('a,b{c}d"e\\f')).toBe('abcdef');
        expect(cleanTag('Mining\u0000\nOps x')).toBe('Mining Ops x');
        expect(cleanTag(',,,')).toBeNull();
        expect(cleanTag(5)).toBeNull();
    });

    it('cuts a tag at 40 and keeps twelve, duplicates by case dropped, each change named', () => {
        const long = 'x'.repeat(50);
        const many = Array.from({ length: 14 }, (_, i) => `Tag ${i}`);
        const { tags, cleaned } = cleanTags(['Salvage', 'salvage', long, 'a,b', ...many]);
        expect(tags).toHaveLength(IDENTITY_BOUNDS.tagsMax);
        expect(tags[0]).toBe('Salvage');
        expect(tags[1]).toBe('x'.repeat(IDENTITY_BOUNDS.tagLengthMax));
        expect(tags[2]).toBe('ab');
        expect(cleaned).toEqual(expect.arrayContaining([
            { from: 'salvage', to: null },
            { from: long, to: 'x'.repeat(40) },
            { from: 'a,b', to: 'ab' },
            { from: 'Tag 9', to: null },
        ]));
        expect(cleanTags('nope')).toEqual({ tags: [], cleaned: [] });
    });

    it('a tag that is only spaces apart is not named as cleaned', () => {
        expect(cleanTags(['  Salvage   ops ']).cleaned).toEqual([]);
    });
});

describe('directoryCopyOf', () => {
    const base = identityOf(
        { name: '  Crimson   Ops ', iconUrl: '/default-logo.png' },
        {
            heroImageUrl: 'https://img.example.org/hero.png', blurb: doc('We fly'), tags: ['Salvage', 'a"b'], recruiting: 'Open',
            discordUrl: 'https://discord.gg/abc', rsiUrl: 'https://robertsspaceindustries.com/orgs/CRIMSON',
        },
    );

    it('a local logo becomes null; the About is plain; tags clean; links by their rules', () => {
        const copy = directoryCopyOf(base);
        expect(copy.logo_url).toBeNull();
        expect(copy.display_name).toBe('Crimson Ops');
        expect(copy.description).toBe('We fly');
        expect(copy.focus_areas).toEqual(['Salvage', 'ab']);
        expect(copy.recruitment_status).toBe('Open');
        expect(copy.banner_url).toBe('https://img.example.org/hero.png');
        expect(copy.discord_invite_url).toBe('https://discord.gg/abc');
        expect(copy.rsi_org_url).toBe('https://robertsspaceindustries.com/orgs/CRIMSON');
    });

    it('an https logo is kept; links failing their rule are null; no switch or count column', () => {
        const copy = directoryCopyOf({ ...base, iconUrl: 'https://img.example.org/i.png', discordUrl: 'https://evil.example.org/', rsiUrl: 'https://robertsspaceindustries.com/' });
        expect(copy.logo_url).toBe('https://img.example.org/i.png');
        expect(copy.discord_invite_url).toBeNull();
        expect(copy.rsi_org_url).toBeNull();
        expect(Object.keys(copy)).not.toEqual(expect.arrayContaining(['is_listed']));
        expect(Object.keys(copy).some((k) => ['is_listed', 'accepts_diplomatic_messages', 'member_count_display'].includes(k))).toBe(false);
    });

    it('copyDifferences names the columns that differ, every one when there is no row', () => {
        const copy = directoryCopyOf(base);
        expect(copyDifferences(null, copy)).toHaveLength(8);
        expect(copyDifferences({ ...copy }, copy)).toEqual([]);
        expect(copyDifferences({ ...copy, focus_areas: ['salvage', 'ab'] }, copy)).toEqual(['focus_areas']);
    });
});

describe('pageLinksOf', () => {
    it('named links first in order, then the more links, at most ten', () => {
        const more = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, label: `L${i}`, url: `https://l${i}.example.org/` }));
        const links = pageLinksOf({ discordUrl: 'https://discord.gg/abc', rsiUrl: 'https://robertsspaceindustries.com/orgs/X', websiteUrl: 'https://x.example.org/', links: more });
        expect(links).toHaveLength(IDENTITY_BOUNDS.pageLinksMax);
        expect(links.slice(0, 4).map((l) => l.id)).toEqual(['brand-discord', 'brand-rsi', 'brand-website', 'm0']);
        expect(pageLinksOf({ discordUrl: '', rsiUrl: '', websiteUrl: '', links: more.slice(0, 2) }).map((l) => l.id)).toEqual(['m0', 'm1']);
    });
});

describe('sharePreviewOf', () => {
    const identity = { name: 'Crimson', motto: 'We answer', heroImageUrl: 'https://img.example.org/hero.png', aboutPlain: 'About words' };

    it('an unpublished page never lends its About or banner', () => {
        const p = sharePreviewOf({ og: {}, identity, published: false, platformImage: 'https://platform.example.org/og.png' });
        expect(p).toEqual({ title: 'Crimson', description: 'We answer', image: 'https://platform.example.org/og.png' });
        const bare = sharePreviewOf({ og: null, identity: { ...identity, motto: '' }, published: false, platformImage: 'p' });
        expect(bare.description).toBe(SHARE_DESCRIPTION_DEFAULT);
    });

    it('a published page lends them; the Open Graph fields win when set', () => {
        expect(sharePreviewOf({ og: {}, identity, published: true, platformImage: 'p' })).toEqual({
            title: 'Crimson', description: 'About words', image: 'https://img.example.org/hero.png',
        });
        expect(sharePreviewOf({ og: { title: 'T', description: 'D', imageUrl: 'https://og.example.org/i.png' }, identity, published: true, platformImage: 'p' }))
            .toEqual({ title: 'T', description: 'D', image: 'https://og.example.org/i.png' });
    });

    it('the About is cut at 160 and computed from the document when no plain copy is given', () => {
        const long = 'word '.repeat(80);
        const p = sharePreviewOf({ og: {}, identity: { name: 'C', motto: '', heroImageUrl: '', about: doc(long) }, published: true, platformImage: 'p' });
        expect(p.description.length).toBeLessThanOrEqual(160);
        expect(p.description.startsWith('word word')).toBe(true);
    });
});

describe('clientInviteOf', () => {
    it("Clients' different invite wins, else the one on Identity, else none", () => {
        expect(clientInviteOf({ discordUrl: 'https://discord.gg/clients' }, { discordUrl: 'https://discord.gg/main' })).toBe('https://discord.gg/clients');
        expect(clientInviteOf({ discordUrl: '' }, { discordUrl: 'https://discord.gg/main' })).toBe('https://discord.gg/main');
        expect(clientInviteOf(null, null)).toBe('');
    });
});

describe('FIELD_AUDIENCES', () => {
    it('is the fixed map the screens and the move notice read', () => {
        expect(AUDIENCES).toEqual(['page', 'clients', 'members', 'discord', 'preview']);
        expect(FIELD_AUDIENCES).toEqual({
            name: AUDIENCES,
            logo: AUDIENCES,
            banner: ['page', 'clients', 'members', 'preview'],
            tagline: ['page', 'clients', 'members', 'preview'],
            founded: ['page'],
            tags: ['page'],
            recruiting: ['page'],
            about: ['page', 'preview'],
            discord: ['page', 'clients'],
            rsi: ['page'],
            website: ['page'],
            links: ['page'],
            colour: ['page', 'clients', 'members', 'preview'],
            ground: ['page'],
        });
        expect(Object.isFrozen(FIELD_AUDIENCES)).toBe(true);
    });
});
