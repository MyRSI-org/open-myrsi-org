import { useCallback } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { useUnsavedPages } from '../publicFace/draftStore';
import { useConsoleHome } from './ConsoleHomeContext';

/**
 * What a console page's tab says beside its word: the work waiting there, a Fix where something is missing, a dot where
 * a draft is not saved. Read from what the console already holds (the home read, the org's settings, the Public face
 * drafts): no read of its own.
 *
 *   Bans & appeals   the appeals waiting (amber: they wait on whoever decides them), the rail's People badge;
 *   Identity         Fix while the org has no name;
 *   Link preview     Fix while a shared link shows no picture (none of its own, and no banner on a public page);
 *   a Branding page with an unsaved draft: the dot (a page may keep more than one, `<page>:<part>`, Identity's colour).
 */
export interface PageMarks {
    count?: number | null;
    urgent?: boolean;
    fix?: boolean;
    unsaved?: boolean;
}

const blank = (v: unknown): boolean => typeof v !== 'string' || v.trim() === '';

export function useAreaMarks(): (page: ConsolePageId) => PageMarks {
    const { read } = useConsoleHome();
    const { brandingConfig, openGraphConfig, publicPageConfig } = useConfig();
    const unsaved = useUnsavedPages();
    const appeals = read.status === 'ok' && read.data.areas.people?.state === 'ok' ? read.data.areas.people.data.appealsWaiting : undefined;
    const noName = blank(brandingConfig?.name);
    // A shared link falls back to the banner while the page is public (lib/brandIdentity.ts sharePreviewOf).
    const noImage = blank(openGraphConfig?.imageUrl) && !(publicPageConfig?.enabled === true && !blank(publicPageConfig?.heroImageUrl));
    return useCallback((page: ConsolePageId): PageMarks => {
        const marks: PageMarks = {};
        if (page === 'people.bans' && appeals !== undefined) { marks.count = appeals; marks.urgent = true; }
        if (page === 'public.name' && noName) marks.fix = true;
        if (page === 'public.preview' && noImage) marks.fix = true;
        if ([...unsaved].some((k) => k === page || k.startsWith(`${page}:`))) marks.unsaved = true;
        return marks;
    }, [appeals, noName, noImage, unsaved]);
}
