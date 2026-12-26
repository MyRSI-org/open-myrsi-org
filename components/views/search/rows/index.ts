import type React from 'react';
import type { SearchedKind } from '../../../../lib/search/kinds';
import type { SearchRowProps } from './SearchRow';
import MemberRow from './MemberRow';
import RequestRow from './RequestRow';
import OperationRow from './OperationRow';
import EventRow from './EventRow';
import SubjectRow from './SubjectRow';
import ReportRow from './ReportRow';
import AdvisoryRow from './AdvisoryRow';
import WikiRow from './WikiRow';
import HullRow from './HullRow';
import CourseRow from './CourseRow';
import ContractRow from './ContractRow';
import ListingRow from './ListingRow';
import LawRow from './LawRow';
import OrderRow from './OrderRow';
import LedgerRow from './LedgerRow';
import StockRow from './StockRow';
import BlueprintRow from './BlueprintRow';
import PartnerRow from './PartnerRow';
import CaseRow from './CaseRow';

export type SearchRowComponent = (props: SearchRowProps) => React.ReactElement;

/** One row a searched kind. Keyed by SearchedKind (lib/search/kinds.ts). */
export type SearchRows = Readonly<Record<SearchedKind, SearchRowComponent>>;

export const SEARCH_ROWS: SearchRows = Object.freeze({
    member: MemberRow,
    request: RequestRow,
    operation: OperationRow,
    event: EventRow,
    subject: SubjectRow,
    report: ReportRow,
    advisory: AdvisoryRow,
    case: CaseRow,
    wiki: WikiRow,
    hull: HullRow,
    stock: StockRow,
    course: CourseRow,
    contract: ContractRow,
    listing: ListingRow,
    ledger: LedgerRow,
    law: LawRow,
    order: OrderRow,
    partner: PartnerRow,
    blueprint: BlueprintRow,
});
