export * from './government/structure.js';
export * from './government/elections.js';
export * from './government/legislation.js';
export * from './government/orders.js';
export * from './government/abolish.js';
export * from './government/restructure.js';
// A seat that ends outside Government (a permanent ban) releases the bill votes it owed.
export { releaseBillVotesOf } from './government/notices.js';
// A member banned for good leaves every case they are a party to and every bench they sit on.
export { onMemberGone } from './government/justice/lifecycle.js';
