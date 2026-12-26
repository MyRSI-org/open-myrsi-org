/**
 * The shell's shared names: the sidebar's id (the menu pill's aria-controls), the menu pill's mark (the drawer gives focus
 * back to it when Esc or its close button shuts it) and the main landmark's id (the skip link's target). Plain module, so the
 * component files export only components.
 */
export const SHELL_SIDEBAR_ID = 'shell-sidebar';
export const SHELL_MENU_PILL_MARK = { 'data-shell-menu-pill': '' } as const;
export const SHELL_MAIN_ID = 'main';

/**
 * Where the phone's bottom bar is drawn and the header's menu pill is not: below md, as the bar's own `md:hidden` draws it
 * (in rem, as Tailwind's `md:` is, so the two agree whatever the browser's default font size).
 */
export const PHONE_BAR_QUERY = '(width < 48rem)';
/** The bottom bar's More, which opens the drawer below md (components/layout/PhoneNavBar.tsx). */
export const SHELL_MORE_MARK = { 'data-shell-more': '' } as const;
/** The header's avatar, the menu that holds the phone bar's other doors: the phone's search field gives focus back to it. */
export const SHELL_AVATAR_MARK = { 'data-shell-avatar': '' } as const;
export const shellAvatar = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-shell-avatar]');

/**
 * What opened the drawer and takes focus back when it shuts: the bottom bar's More below md (the header draws no menu pill
 * there), the menu pill from md to lg.
 */
export const shellMenuPill = (): HTMLElement | null => {
    const phone = typeof window.matchMedia === 'function' && window.matchMedia(PHONE_BAR_QUERY).matches;
    return (phone ? document.querySelector<HTMLElement>('[data-shell-more]') : null)
        ?? document.querySelector<HTMLElement>('[data-shell-menu-pill]');
};
