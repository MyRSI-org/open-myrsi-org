import DeskPage from '../desk/DeskPage';

/**
 * The desk, rebuilt on the money kit (desk/**); the bands follow the work, several rows are confirmed in one gesture
 * (each its own call), payouts are paid per operation, and a ready operation is settled from here through the
 * settlement sheet (settle/SettlementSheet.tsx).
 */
export const DeskEntry = DeskPage;
