/** The room the phone's own clock takes in an installed app, where the page runs under it: a strip of the chrome held at the
 *  top of the page, so the band (or the sign-in door's first line) starts below it. No height in a browser. The page's outermost
 *  root draws it, so it stands over the maintenance strip too. */
export const CLOCK_STRIP = "before:content-[''] before:sticky before:top-0 before:z-30 before:block before:shrink-0 before:h-(--shell-inset-top) before:bg-chrome";
