import { useMemo, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { aboutPlainOf, identityOf, sharePreviewOf } from '../../../../../lib/brandIdentity';
import { localHour, partOfDay } from '../../../home/bridgeModel';
import { firstName } from '../shell/consoleNav';
import type { WallInput } from './BrandTiles';
import { themeOf } from './identityModel';
import { DEFAULT_ACCENT } from '../../appearance/identityForm';
import { termsPublished } from '../../../help/termsModel';

/**
 * The saved identity as the audience tiles draw it (Clients' and Members' previews, the tiles larger): what is in force now,
 * from the config bundle. The greeting is the viewer's own; no figure the bundle does not hold (the roster's count is null).
 * The accent only while "Use our own accent" is on (lib/orgTheme paints it only then); off, the platform's default.
 */
export function useSavedWall(): WallInput {
    const { currentUser } = useAuth();
    const { brandingConfig, publicPageConfig, themeConfig, openGraphConfig } = useConfig();
    const [host] = useState(() => (typeof window === 'undefined' ? '' : window.location.host));
    // The greeting's hour, read once on mount (a render is never the clock).
    const [now] = useState(() => Date.now());
    return useMemo(() => {
        const id = identityOf(brandingConfig, publicPageConfig);
        const aboutPlain = aboutPlainOf(id.about);
        return {
            name: id.name, iconUrl: id.iconUrl, heroImageUrl: id.heroImageUrl, motto: id.motto, tags: id.tags, aboutPlain,
            recruiting: id.recruiting, accent: themeConfig?.enabled === true ? themeOf(themeConfig).accent : DEFAULT_ACCENT, memberCount: null, host,
            termsSaved: termsPublished(brandingConfig),
            greeting: `${partOfDay(localHour(now, currentUser?.timezone))}, ${firstName(currentUser?.name)}.`,
            share: sharePreviewOf({
                og: openGraphConfig,
                identity: { name: id.name, motto: id.motto, heroImageUrl: id.heroImageUrl, aboutPlain },
                published: publicPageConfig?.enabled === true,
                platformImage: '',
            }),
        };
    }, [brandingConfig, publicPageConfig, themeConfig, openGraphConfig, currentUser?.name, currentUser?.timezone, host, now]);
}
