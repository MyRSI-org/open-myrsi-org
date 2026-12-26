// Phase 0 surface kit. Only paints under a <Surface> root.
export { default as Surface } from './surface/Surface';
export type { SurfaceKind } from './surface/Surface';
export { default as TopBar, BrandMark } from './surface/TopBar';
export type { TopBarSize, BrandMarkSize } from './surface/TopBar';
export { default as TabStrip } from './surface/TabStrip';
export type { TabItem, TabTone } from './surface/TabStrip';
export { default as MonoLabel } from './surface/MonoLabel';
export type { MonoLabelSize, MonoLabelTone, MonoLabelTag, MonoLabelWeight, MonoLabelTracking } from './surface/MonoLabel';
export { default as Chip } from './surface/Chip';
export type { ChipTone, ChipSize } from './surface/Chip';
export { default as StatStrip } from './surface/StatStrip';
export type { StatCell, StatTone, StatSubTone } from './surface/StatStrip';
export { default as SeatBar } from './surface/SeatBar';
export type { SeatBarSize } from './surface/SeatBar';
export { seatPct, seatTone } from './surface/seat';
export type { SeatTone } from './surface/seat';
export { default as Banner } from './surface/Banner';
export type { BannerTone, BannerVariant } from './surface/Banner';
export { default as Panel } from './surface/Panel';
export type { PanelPadding, PanelTone, PanelTag } from './surface/Panel';
export { default as ActionButton } from './surface/ActionButton';
export type { ActionButtonVariant, ActionButtonSize } from './surface/ActionButton';

// Primitives by promotion (the recipes are the spec).
export { default as Field, TextInput, Select, TextArea, useFieldControl, INPUT_CLASS } from './surface/Field';
export type { FieldProps, FieldControl, TextInputProps, SelectProps, TextAreaProps } from './surface/Field';
// The typed-phrase confirm: one part for every destructive act confirmed by typing a phrase.
export { default as TypedPhraseField } from './surface/TypedPhraseField';
export type { TypedPhraseFieldProps } from './surface/TypedPhraseField';
export { useTypedPhrase, phraseMatches } from './surface/typedPhrase';
export type { TypedPhrase, PhraseMatch } from './surface/typedPhrase';
export { default as Switch } from './surface/Switch';
export type { SwitchProps } from './surface/Switch';
export { default as Segmented } from './surface/Segmented';
export type { SegOption, SegmentedOptions, SegmentedSize } from './surface/Segmented';
export { default as Slider } from './surface/Slider';
export { default as ToastHost, Toast } from './surface/Toast';
export type { ToastItem, ToastAction, ToastTone, ToastItemVariant } from './surface/Toast';
export { default as Modal } from './surface/Modal';
export type { ModalProps, ModalSize, ModalTone } from './surface/Modal';
export { refusalWords } from './surface/refusalWords';
export { default as Popover } from './surface/Popover';
export type { PopoverProps, PopoverTriggerProps, PopoverPlacement, PopoverRole } from './surface/Popover';
export { useTooltip, placeTip } from './surface/Tooltip';
export type { TooltipOptions, TooltipHandle, TooltipAnchorProps, TooltipPlacement } from './surface/Tooltip';
export { default as RowTable } from './surface/RowTable';
export type { Column, RowTableProps, RowTableSort, RowDensity, ColumnBand } from './surface/RowTable';

// Nine components with one owner each. A module that keeps a local version of any of these
// is a defect.
export { default as StatusChip } from './surface/StatusChip';
export type { StatusChipProps } from './surface/StatusChip';
export { default as Provenance, ProvenanceEmpty } from './surface/Provenance';
export type { ProvenanceProps, ProvenanceEmptyProps } from './surface/Provenance';
export { default as WithheldRow, WithheldSummary } from './surface/Withheld';
export type { WithheldInfo, WithheldRowProps, WithheldReason, WithheldSummaryProps, WithheldDensity } from './surface/Withheld';
export { default as Lease, leaseState, leaseRemaining, DEFAULT_LAPSING_WITHIN_MS, LEASE_TICK_MS } from './surface/Lease';
export type { LeaseState, LeaseProps, LeaseSetBy, LeaseInstant } from './surface/Lease';
export { default as Freshness, assertNotZero } from './surface/Freshness';
export type { FreshnessState, FreshnessProps } from './surface/Freshness';
export { default as Refreshing } from './surface/Refreshing';
// The three states every read draws, one look and one set of words app-wide.
export { Skeleton, SkeletonRows, SkeletonBlock } from './surface/Skeleton';
export { default as ReadFailed } from './surface/ReadFailed';
export { readFailedWords } from './surface/readFailedWords';
export type { ReadFailedProps, ReadFailedDensity } from './surface/ReadFailed';
export { default as EmptyNote } from './surface/EmptyNote';
export type { EmptyNoteProps, EmptyNoteDensity } from './surface/EmptyNote';
export { EMPTY_DRAWINGS } from './surface/emptyDrawings';
export type { EmptyDrawingName } from './surface/emptyDrawings';
export { default as SectionHead } from './surface/SectionHead';
export type { SectionHeadProps, SectionHeadLevel, SectionHeadSize } from './surface/SectionHead';
export { default as Fact } from './surface/Fact';
export type { FactProps, FactLayout, FactSize, FactTone, FactFrame } from './surface/Fact';
export { default as CarrierUnavailable } from './surface/CarrierUnavailable';
export type { CarrierUnavailableProps } from './surface/CarrierUnavailable';
export { default as Reach } from './surface/Reach';
export type { ReachProps, ReachChannel, ReachUnreachable, ReachSend, ReachNarrow } from './surface/Reach';
export { default as OwedRow } from './surface/OwedRow';
export type { OwedRowProps, OwedKind, OwedDensity, OwedTile, OwedCta, OwedTileTone, OwedVariant, OwedFold } from './surface/OwedRow';
export { default as UpliftNotice, UpliftItemList, MAX_UPLIFT_ITEMS } from './surface/UpliftNotice';
export type { UpliftItem, UpliftNoticeProps } from './surface/UpliftNotice';
// The three voices' mark and the platform's notice band.
export { default as VoiceMark } from './surface/VoiceMark';
export type { VoiceMarkProps, VoiceMarkSize } from './surface/VoiceMark';
export { default as PlatformNotice } from './surface/PlatformNotice';
export type { PlatformNoticeProps, PlatformNoticeVariant } from './surface/PlatformNotice';
export { default as UpdateNotice } from './surface/UpdateNotice';
export type { UpdateNoticeProps, UpdateNoticeVariant } from './surface/UpdateNotice';
export { default as Setting } from './surface/Setting';
export type { SettingProps, SettingConsequence, SettingConsequenceCounted, SettingConsequenceWorded, SettingLink, SettingDensity, SettingStateNote } from './surface/Setting';
export { default as EraOffer, EraMark } from './surface/Era';
export type { EraOfferProps, EraMarkProps, EraChange, EraTrigger } from './surface/Era';

// The wizard's rail and the kit's image input.
export { default as StepRail } from './surface/StepRail';
// People Ops' kit parts.
export { default as StageBoard } from './surface/StageBoard';
export { stageAgeWords, readersWords, withheldAgeWords } from './surface/peopleOpsMeasure';
export type { StageBoardProps, StageDef, StageCardDef, StageOutcome, StageTone } from './surface/StageBoard';
export { default as SealBand } from './surface/SealBand';
export type { SealBandProps } from './surface/SealBand';
// The one sanction list.
export { default as SanctionList } from './surface/SanctionList';
export type { SanctionLine, SanctionListProps } from './surface/SanctionList';
// Justice's two parts (Government 24s): a statement taken in turn, and the bench with its checks and draw count.
export { default as StatementRow } from './surface/StatementRow';
export type { StatementRowProps } from './surface/StatementRow';
export { default as BenchCard } from './surface/BenchCard';
export type { BenchCardProps, BenchJudge } from './surface/BenchCard';
export { hrSanctionLines, shownSanctionLines, RECOMMENDS_NOTE } from './surface/sanctionListMeasure';
export type { SanctionLineWords, SanctionSplit } from './surface/sanctionListMeasure';
export type { StepRailStep, StepRailProps, StepRailSize } from './surface/StepRail';
export { default as ImageField } from './surface/ImageField';
export type { ImageFieldProps, ImageFieldPreview } from './surface/ImageField';

// A rank's insignia: the one rendering of an org's rank image.
export { default as RankInsignia, RankCell } from './surface/RankInsignia';
export type { RankInsigniaProps, RankInsigniaSize } from './surface/RankInsignia';

// The member chip: the one rendering of a person.
export { default as MemberChip, MemberAvatar, MemberPeek, GUEST_MARK } from './surface/MemberChip';
export type { MemberChipProps, MemberChipDensity, MemberAvatarProps, MemberPeekProps } from './surface/MemberChip';
export { MemberChipGuestsContext, useMemberChipGuest } from './surface/memberChipGuests';
export type { ChipGuests } from './surface/memberChipGuests';
export { MemberChipRosterContext, useMemberChipRoster, EMPTY_MEMBER_CHIP_ROSTER } from './surface/memberChipRoster';
export type { MemberChipRoster } from './surface/memberChipRoster';

// v16 — the service record's soul (Personnel pass [#1q]): awards as a ribbon rack, a history as a timeline.
export { default as RibbonRack, Ribbon } from './surface/RibbonRack';
export { ribbonStripes } from './surface/ribbon';
export type { RibbonItem, RibbonRackProps, RibbonSize } from './surface/RibbonRack';
export { default as Timeline, TimelineItem } from './surface/Timeline';
export type { TimelineProps, TimelineItemProps, TimelineTone } from './surface/Timeline';

// The Logistics kit parts: discrete kit as a comb, bulk against a level, the one DIAL every module's ring uses
// (Fleet readiness next), a place as path over label, a queue as one row, and the era's confirm.
export { default as Comb } from './surface/Comb';
export type { CombProps, CombSize } from './surface/Comb';
export { default as LevelBar } from './surface/LevelBar';
export type { LevelBarProps } from './surface/LevelBar';
export { default as Dial } from './surface/Dial';
export type { DialProps, DialSize, DialTone } from './surface/Dial';
export { default as PlaceLabel } from './surface/PlaceLabel';
export {
    combTotal, combFits, conditionWords, COMB_CONDITIONS, COMB_MAX_TEETH, levelTone, levelWords, dialArc, placeLine, pathStops, stainReach, STAIN_SPAN_DAYS,
} from './surface/logisticsMeasure';
export type { CombCondition, LevelTone } from './surface/logisticsMeasure';
export type { PlaceLabelProps } from './surface/PlaceLabel';
export { default as QueueRow } from './surface/QueueRow';
export { default as AgeStain } from './surface/AgeStain';
export type { AgeStainProps } from './surface/AgeStain';
export type { QueueRowProps, QueueTone } from './surface/QueueRow';
export { EraConfirm } from './surface/Era';
export type { EraConfirmProps, EraConfirmRow } from './surface/Era';
// A figure, the committed hatch, a split, a run of periods, the signed line, a value to copy, a choice drawn as
// cards, and a module page's bar. Fleet reuses ChoiceCard and CategoryBar.
export { default as Money } from './surface/Money';
export type { MoneyProps, MoneySize, MoneySign, MoneyState, MoneyTone } from './surface/Money';
export { default as CommitBar } from './surface/CommitBar';
export type { CommitBarProps } from './surface/CommitBar';
export { default as CategoryBar } from './surface/CategoryBar';
export type { CategoryBarProps, CategorySegment, CategoryTone } from './surface/CategoryBar';
export { default as TrendComb } from './surface/TrendComb';
export type { TrendCombProps, CombBar } from './surface/TrendComb';
export { default as SignedLine } from './surface/SignedLine';
export type { SignedLineProps } from './surface/SignedLine';
// The division grid, the empty chair and the ranked ballot (the passage rail is StepRail variant="passage", the
// quorum line LevelBar `marker`).
export { default as DivisionGrid } from './surface/DivisionGrid';
export type { DivisionGridProps, DivisionSeat } from './surface/DivisionGrid';
// v16 design wave (the government chamber): a chamber's seats in its layout, coloured by the division, who sits or office.
export { default as Chamber, ChamberKey, ChamberPreview } from './surface/Chamber';
export type { ChamberProps, ChamberSeat, ChamberKeyProps } from './surface/Chamber';
export { CHAMBER_LAYOUTS, CHAMBER_LAYOUT_WORDS, DEFAULT_CHAMBER_LAYOUT, isChamberLayout, officeOrderOf } from './surface/chamberMeasure';
export type { ChamberLayout, ChamberColouring, ChamberCount } from './surface/chamberMeasure';
export { default as EmptyChair } from './surface/EmptyChair';
export type { EmptyChairProps } from './surface/EmptyChair';
export { default as RankedBallot } from './surface/RankedBallot';
export type { RankedBallotProps, RankedChoice } from './surface/RankedBallot';
export { default as CopyValue } from './surface/CopyValue';
export type { CopyValueProps } from './surface/CopyValue';
export { default as ChoiceCard } from './surface/ChoiceCard';
export type { ChoiceCardProps, ChoiceOption } from './surface/ChoiceCard';
export { default as PageBar } from './surface/PageBar';
export type { PageBarProps, PageCrumb } from './surface/PageBar';
// The page frame, the 1480 cap, full bleed or the reading width, on ModuleHeader's gutter.
export { default as PageBody } from './surface/PageBody';
export { pageBodyClass, PAGE_WIDTH, PAGE_GUTTER } from './surface/pageFrame';
export type { PageBodyProps } from './surface/PageBody';
export type { PageWidth } from './surface/pageFrame';
// A module page's header (its sections as tabs; a sheet of them on a phone).
export { default as ModuleHeader } from './surface/ModuleHeader';
export type { HeaderAct, ModuleHeaderProps, ModuleSection } from './surface/ModuleHeader';
export { default as SectionSheet } from './surface/SectionSheet';
export type { SectionSheetProps } from './surface/SectionSheet';
// How old the waiting work is, and a figure now and once confirmed.
export { default as AgeingBars } from './surface/AgeingBars';
export type { AgeingBarsProps, AgeingBucket, AgeingTone } from './surface/AgeingBars';
export { default as BeforeAfter } from './surface/BeforeAfter';
export type { BeforeAfterProps } from './surface/BeforeAfter';
// Rows against a week, blocks across the days they cover (the hull calendar). Fleet also adds StatStrip
// variant="funnel", Comb capacity mode and ChoiceCard's dashed chip (the module bar is the kit PageBar).
export { default as WeekGrid } from './surface/WeekGrid';
export { blockSpan } from './surface/weekGridMeasure';
export type { WeekGridProps, WeekGridRow, WeekGridBlock, WeekBlockState } from './surface/WeekGrid';
// The Money section, first run); ONE figure card (a label, a figure or an exact count, a line, a tone; a button that
// narrows the list under it).
export { default as FigureCard } from './surface/FigureCard';
export type { FigureCardProps, FigureTone, FigureDot } from './surface/FigureCard';
export { default as NumberedStep } from './surface/NumberedStep';
export type { NumberedStepProps } from './surface/NumberedStep';
// A tile whose size is the thing's size class (the command reading's hulls).
export { default as ScaleTile } from './surface/ScaleTile';
export { scaleTileBox } from './surface/scaleTileMeasure';
export type { ScaleTileProps, ScaleTileTone } from './surface/ScaleTile';
// A parent switch and the settings under it, read as one family (Admin › Modules).
export { default as SettingFamily } from './surface/SettingFamily';
export type { SettingFamilyProps } from './surface/SettingFamily';
// Named counts side by side that tick up once (the Q-Record's on time · late · damaged).
export { default as Tally } from './surface/Tally';
export type { TallyProps, TallyItem, TallyTone } from './surface/Tally';
// Signature touch 05 — an operation's seats as cells you can count, the viewer's own in the accent.
export { default as SeatStrip } from './surface/SeatStrip';
export { seatStripWords, SEAT_CELLS_MAX, SEAT_CELLS_MAX_ROW } from './surface/seatStripWords';
export type { SeatStripProps, SeatStripSize } from './surface/SeatStrip';
// A store's door on the Logistics Overview; its glyph, what it holds, a few live figures and the work waiting there
// as one button.
export { default as StoreDoor, DOOR_ROWS } from './surface/StoreDoor';
export type { StoreDoorProps, StoreDoorAct } from './surface/StoreDoor';
// One filter bar and one pager: search first, facets as round menu pills, the one status-like facet as a counted
// quick row that wraps, a live count, the view slot; a phone's Filters sheet; one page footer for every long list
// (client-held rows or a server cursor).
export { default as FilterBar, KitSearch } from './surface/FilterBar';
export type { FilterBarProps, BarFacet, BarQuick, BarSearch, BarCount } from './surface/FilterBar';
export { default as FacetMenu } from './surface/FacetMenu';
export type { FacetMenuProps, FacetOption } from './surface/FacetMenu';
export { default as ActiveChips } from './surface/ActiveChips';
export type { ActiveChip, ActiveChipsProps } from './surface/ActiveChips';
export { default as FilterSheet } from './surface/FilterSheet';
export type { FilterSheetProps, SheetFacet } from './surface/FilterSheet';
export { default as CountedFilter } from './surface/CountedFilter';
export type { CountedFilterOption, CountedFilterTone, CountedFilterClasses } from './surface/CountedFilter';
export { default as Pager } from './surface/Pager';
export type { PagerProps } from './surface/Pager';
export { usePagedRows, usePageSize } from './surface/usePagedRows';
export type { PagedRows } from './surface/usePagedRows';
export { useCursorPages } from './surface/useCursorPages';
export type { CursorPage, CursorPages } from './surface/useCursorPages';
export { FACET_FIND_AT, PAGE_SIZES, countWords, pageWords, facetWord } from './surface/filterKit';
// v16 (Broadcasts, the org's quiet voice) — the org's notice as a row, every notice up now in one panel, and several
// choices drawn as cards (the notice composer's "Who sees it").
export { default as OrgNoticeGroup, OrgNotice, OrgPlate } from './surface/OrgNotice';
export type { OrgNoticeProps, OrgNoticeGroupProps, OrgNoticeData } from './surface/OrgNotice';
export { CheckCards } from './surface/ChoiceCard';
export type { CheckCardsProps } from './surface/ChoiceCard';
// The threat word and its colour, how sure the file is, a subject as a chip with its peek (the twin of MemberChip), and
// a span of time as a rail (a bulletin's window, a threat word's decay path).
export { default as StandingMark } from './surface/StandingMark';
export type { StandingMarkProps, StandingMarkSize } from './surface/StandingMark';
export { default as ConfidencePips } from './surface/ConfidencePips';
export type { ConfidencePipsProps, ConfidencePipsSize } from './surface/ConfidencePips';
export { default as SubjectChip } from './surface/SubjectChip';
export type { SubjectChipProps, SubjectChipData, SubjectChipDensity, SubjectKind, SubjectPeek, SubjectPeekAction, SubjectPeekFact, SubjectPeekRecord } from './surface/SubjectChip';
export { SubjectChipGateContext } from './surface/subjectChipGate';
export type { SubjectChipGate } from './surface/subjectChipGate';
export { default as WindowRail } from './surface/WindowRail';
export type { WindowRailProps, WindowRailSegment, WindowTone } from './surface/WindowRail';
export {
    STANDING_KEYS, STANDING_WORDS, NOT_CHECKED_WORD, isStandingKey, standingWord, CONFIDENCE_STEPS, CONFIDENCE_WORDS, CONFIDENCE_PIPS,
    NO_RECORD_WORD, confidenceFill, confidenceWord, isConfidenceStep, isSubjectId, subjectHref, railMeasure, timeLeftWords,
    STANDING_HUE, standingHue, STANDING_TEXT, LADDER_RUNGS, STANDING_RUNGS, standingRungs, standingScale,
} from './surface/intelMeasure';
export type { StandingKey, ConfidenceStep, RailMeasure, RailPart, RailSegmentInput, StandingHue, StandingThresholds, StandingScaleMeasure } from './surface/intelMeasure';
// The Intelligence directions: the score on its scale, under a verdict.
export { default as StandingScale } from './surface/StandingScale';
export type { StandingScaleProps } from './surface/StandingScale';
// The element in one shape for a solo and a crew, and the week's cover.
export { default as CrewCard } from './surface/CrewCard';
export { crewCardFacts, coverGapCount } from './surface/dutyKitMeasure';
export type { CrewCardProps, CrewCardKind, CrewCardState } from './surface/CrewCard';
export { default as CoverGrid } from './surface/CoverGrid';
export type { CoverGridProps, CoverLine, CoverCell, CoverCellState } from './surface/CoverGrid';
// The Academy's parts: two tracks, a verdict cell, the award seal.
export { default as TwoTrackBar } from './surface/TwoTrackBar';
export type { TwoTrackBarProps, TrackCount } from './surface/TwoTrackBar';
export { default as VerdictCell } from './surface/VerdictCell';
export type { VerdictCellProps } from './surface/VerdictCell';
export { default as AwardSeal } from './surface/AwardSeal';
export type { AwardSealProps } from './surface/AwardSeal';
export { trackShare, readTrackWords, judgedTrackWords, verdictNoteOf } from './surface/academyMeasure';
// The Marketplace's parts: backed or not, the rating dial with its count, the org as actor (shared with Alliances).
export { default as BackedBadge } from './surface/BackedBadge';
export type { BackedBadgeProps } from './surface/BackedBadge';
export { default as RatingDial } from './surface/RatingDial';
export type { RatingDialProps } from './surface/RatingDial';
export { BACKED_BADGE, ratingDialState, ratedContractsWords } from './surface/marketplaceMeasure';
export type { BackedBadgeKind, BackedTone, RatingDialState } from './surface/marketplaceMeasure';
export { default as OrgActorMark, ORG_ACTOR_SUB } from './surface/OrgActorMark';
export type { OrgActorMarkProps } from './surface/OrgActorMark';
// The Alliances parts: the two scales' word, silence as a stain, what crosses per day, a term.
export { default as StandingWord, READING_NOT_SET, NOT_KNOWN } from './surface/StandingWord';
export type { StandingWordProps } from './surface/StandingWord';
export { default as ContactStain, CONTACT_UNAVAILABLE } from './surface/ContactStain';
export type { ContactStainProps } from './surface/ContactStain';
export { default as FlowComb, FLOW_UNAVAILABLE } from './surface/FlowComb';
export type { FlowCombProps } from './surface/FlowComb';
export { default as TermRow } from './surface/TermRow';
export type { TermRowProps } from './surface/TermRow';
export { STANDING_WORD, READING_WORD, TERM_WORDS, TERM_STATE, TERM_DIRECTION, contactStainOf, contactWords, standingAgeWords, flowTeeth, flowWords } from './surface/allianceKitMeasure';
export type { AllianceHue, ContactTone, FlowDay, FlowTooth, TermDirection } from './surface/allianceKitMeasure';
// One hull loan, its facts and its acts.
export { default as LoanCard } from './surface/LoanCard';
export { overdueWords } from './surface/loanCardMeasure';
export type { LoanCardProps, LoanCardAct, LoanWentOutTone } from './surface/LoanCard';
// One repair job, its mark, report, facts and acts.
export { default as RepairCard } from './surface/RepairCard';
export type { RepairCardProps, RepairCardAct, RepairCardFact, RepairMarkTone } from './surface/RepairCard';
// One drawn diagram in the library, and the card that starts one.
export { default as DiagramCard, DiagramNewCard } from './surface/DiagramCard';
export type { DiagramCardProps, DiagramCardAct } from './surface/DiagramCard';
// The canvas's grid (a wall, a card, a stacked list by @container), its group frames and tiles, the crew ring.
export { default as DiagramGrid, ElementFrame, DiagramTile, DiagramLoose, DiagramScaleLegend } from './surface/DiagramGrid';
export type { DiagramGridProps, ElementFrameProps, DiagramTileProps, DiagramArea, DiagramTone, DiagramControl } from './surface/DiagramGrid';
// v16 Fleet at a glance (w6-fleet): a ship as a silhouette whose length is its hull size (static, no data).
export { default as ShipGlyph, ShipGlyphLegend } from './surface/ShipGlyph';
export type { ShipGlyphProps, ShipGlyphSize } from './surface/ShipGlyph';
export { default as CrewRing } from './surface/CrewRing';
export { crewWords } from './surface/crewWords';
export type { CrewRingProps } from './surface/CrewRing';
