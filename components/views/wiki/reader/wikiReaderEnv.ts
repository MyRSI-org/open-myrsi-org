import { createContext } from 'react';

/**
 * What the page around a body lets its link chips do (components/views/wiki/reader/WikiLinkChip.tsx). WikiView provides it;
 * a chip with nothing here is words only (the v15 page's own tests mount the reader without it).
 */
export interface WikiReaderEnv {
    /** Open a page of the Wiki in place. */
    openPage?: (id: string) => void;
    /** A page's address, so a page link is a real link (a new tab, a copied link). */
    pageHref?: (id: string) => string;
    /** Write the page a red link names (wiki:add_page): New page with the words filled. */
    writePage?: (label: string) => void;
    /** The door: Request clearance, only where the viewer may file it. */
    requestClearance?: () => void;
    openUnit?: (id: number) => void;
    openHull?: (id: number) => void;
    /** Open a course's page in the Academy (Linked from's Lessons). */
    openCourse?: (id: string) => void;
    /** Open an operation (Linked from's Operations). */
    openOperation?: (id: string) => void;
}

export const WikiReaderEnvContext = createContext<WikiReaderEnv>({});
