/**
 * Justice's pickers (Refer a case; Call a member and Name an Advocate on the case record): a radio list over what the page
 * holds, ids only, each checked again by the server. The members are the org's directory (MembersContext: no Client by the
 * Client ROLE ID, no departed member); when that window may be cut the picker says so. The parts live in
 * components/shared/MemberPick (People Ops' pickers use the same field); they are named here for this module's imports.
 */
export { LIST, MemberPick, PickRow, SHOWN, type ChipMember } from '../../../shared/MemberPick';
