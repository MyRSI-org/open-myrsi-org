/**
 * People. The four pages, each the area's own component; a person or a permission set opened from a list is the page's
 * `item`, so Back returns to the list and a link can name one (`?view=admin&page=people.members&item=42`,
 * `…&page=people.sets&item=7`, `…&page=people.bans&item=ban-42`).
 */
export { default as MembersPage } from '../people/MembersPage';
export { default as ClientsPage } from '../people/ClientsPage';
export { default as BansPage } from '../people/BansPage';
export { default as SetsPage } from '../people/SetsPage';
// Members' asks for access (`?view=admin&page=people-asks`, the owed row's link).
export { default as AccessAsksPage } from '../people/AccessAsksPage';
// People Ops' setup (`…&page=people.protocols&item=4` opens a protocol).
export { default as RecruitingPage } from '../people/setup/RecruitingPage';
export { default as OnboardingCasesPage } from '../people/setup/OnboardingCasesPage';
export { default as ProtocolsPage } from '../people/setup/ProtocolsPage';
