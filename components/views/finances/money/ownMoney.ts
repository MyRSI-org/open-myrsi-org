/**
 * Whether the viewer has money of their own in Finances; Finances on and not a Client. My money
 * (`?view=finances&page=money`) opens on it under either preset (it reads `finance_my`, never the treasury), the nav
 * offers Finances on it, and every "Your money" link uses it. One hook for the module and the record's rail
 * (hooks/useOwnPages.ts).
 */
export { useOwnMoneyOpen } from '../../../../hooks/useOwnPages';
