/**
 * Every card's header is the org's accent, app-wide; grey only with a reason written beside it. Operations and People Ops carry their own checks
 * (debriefCardHeaders, opAwardsPanel, opsAwardsPending, opOrderTabs, opRunPhase, createOperation, the People Ops tests). The heavier ones carry the
 * check in their own test (memberHome; Home's widgets and Needs you; a Government record's card and the motion's header row; the portal's editor
 * cards; the craft card's Materials; the client record's Trading record). A head that goes back to grey turns this red. A status tone a head names
 * (danger, warn) is kept, and that is checked too.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import SettingsCard from '../components/views/personnel/settings/SettingsCard';
import ManageBlock from '../components/views/personnel/record/ManageBlock';
import RecordSection from '../components/views/personnel/record/RecordSection';
import SectionHead from '../components/shared/ui/surface/SectionHead';
import RulePanel from '../components/views/finances/accounts/RulePanel';
import RepairCard from '../components/shared/ui/surface/RepairCard';
import DiagramCard from '../components/shared/ui/surface/DiagramCard';
import { ElementFrame } from '../components/shared/ui/surface/DiagramGrid';
import HubPanel from '../components/views/logistics/HubPanel';
import EraOffer from '../components/shared/ui/surface/Era';
import AiRead from '../components/views/intel/AiRead';
import { Section as HelpSection } from '../components/help/HowItWorks';
import { AcademyCard } from '../components/views/academy/learning/learningParts';
import { TemplateFrame } from '../components/views/wiki/reader/wikiFrames';
import { LinkedFrom } from '../components/views/wiki/reader/WikiFoot';
import { WikiReadingCard } from '../components/views/wiki/reader/WikiReadingCard';
import { HomeCardHead } from '../components/views/wiki/WikiHomePage';
import { LaneHead as MemberReportsLaneHead } from '../components/views/admin/console/support/MemberReportsPage';
import { MarketCard } from '../components/views/marketplace/shared/marketParts';
import { AllianceCard } from '../components/views/alliances/shared/allianceParts';
import EmptyKinds from '../components/views/search/EmptyKinds';

const ACCENT = /\btext-accent\b/;
const GREY = /\btext-(ink|ink-2|mute|dim|faint)\b/;
const head = (name: string | RegExp) => screen.getByRole('heading', { name });
const isAccent = (el: Element) => {
    expect(el.className).toMatch(ACCENT);
    expect(el.className).not.toMatch(GREY);
};

describe('every card header is the accent, outside Operations and People Ops', () => {
    it('Personnel: a settings card, a manage block and a record section', () => {
        render(
            <>
                <SettingsCard title="Display">body</SettingsCard>
                <ManageBlock title="Rank">body</ManageBlock>
                <RecordSection id="money" title="Money" owner="finances" icon="fa-solid fa-coins">body</RecordSection>
            </>,
        );
        isAccent(head('Display'));
        isAccent(head('Rank'));
        isAccent(head('Money'));
        // w6 (the service record): a record card's head is one accent title, no glyph beside it.
        expect(document.querySelector('i.fa-coins')).toBeNull();
    });

    it('Personnel: a danger card keeps the risk tone it names', () => {
        render(
            <>
                <SettingsCard title="Delete account" tone="danger">body</SettingsCard>
                <ManageBlock title="Remove" tone="danger">body</ManageBlock>
            </>,
        );
        expect(head('Delete account').className).toMatch(/\btext-risk\b/);
        expect(head('Remove').className).toMatch(/\btext-risk\b/);
    });

    it('Finances: a section head and a rule panel', () => {
        render(
            <>
                <SectionHead title="Recent entries" />
                <RulePanel id="rule" icon="fa-scale-balanced" title="Spending rules">body</RulePanel>
            </>,
        );
        isAccent(head('Recent entries'));
        const rule = screen.getByText('Spending rules');
        expect(rule.className).toMatch(ACCENT);
    });

    it('Fleet: a band head, a repair card’s head, a diagram card’s and a diagram group’s', () => {
        render(<><SectionHead rule title="Berths" /><RepairCard hull="SECOND WIND" model="Aegis Vulture" mark={{ text: 'Raised 11 days ago', tone: 'warn' }} />
            <DiagramCard name="Convoy order" kind="Formation" line="3 hulls" marks={{ ships: 3, slots: 0, withheld: 0 }} />
            <ElementFrame area={{ col: 0, row: 0, cols: 4, rows: 2 }} name="ALPHA" purpose="Search" line="0 of 2 hulls" /></>);
        isAccent(head('ALPHA · Search · 0 of 2 hulls'));
        isAccent(head('Berths'));
        isAccent(head('SECOND WIND'));
        isAccent(head('Convoy order'));
    });

    it('Logistics: a hub panel, its warn tone kept, and the era card', () => {
        render(
            <>
                <HubPanel title="Stock">body</HubPanel>
                <HubPanel title="Below minimum" tone="warn">body</HubPanel>
                <EraOffer
                    next={4}
                    current={{ number: 3, days: 142 }}
                    survives={['every Q-Record']}
                    changes={[{ count: 3, text: 'listings deactivated' }]}
                    onStart={vi.fn()}
                    onDismiss={vi.fn()}
                />
            </>,
        );
        isAccent(head('Stock'));
        expect(head('Below minimum').className).toMatch(/\btext-warn\b/);
        isAccent(head(/Start a new era/));
        isAccent(head('What survives'));
        isAccent(head(/What changes/));
    });

    it('Search: the kinds of nothing are headed in the accent; could not look keeps the risk tone it names', () => {
        render(<EmptyKinds term="kestrel" results={0} everywhere={[]} recent={['Service requests']} failed={['Wiki']} onRetry={() => undefined} off={[{ module: 'Marketplace', things: 'listings' }]} />);
        isAccent(head('We looked at some of it'));
        isAccent(head('There is nothing to look in'));
        expect(head('We could not look').className).toMatch(/\btext-risk\b/);
    });

    it('Intelligence: the AI summary card', () => {
        render(<AiRead read={{ summary: 'Quiet lately.', model: 'm', generatedAt: '2026-10-19T00:00:00.000Z' }} when={() => 'today'} />);
        isAccent(head('AI summary'));
    });

    it('the admin console: a block head, a structure section head and a form eyebrow', () => {
        render(
            <>
                <SectionHead as="h3" size="sm" id="carries" title="What it carries" />
                <SectionHead rule title="What reads this unit" />
                <SectionHead rule title="Name plate" />
            </>,
        );
        isAccent(head('What it carries'));
        isAccent(head('What reads this unit'));
        isAccent(head('Name plate'));
    });

    it('Academy: the member screens\' card, its head and its glyph', () => {
        render(<AcademyCard title="On your calendar" icon="fa-calendar-day">body</AcademyCard>);
        isAccent(head('On your calendar'));
        expect(document.querySelector('i.fa-calendar-day')?.className).toMatch(ACCENT);
    });

    it('Academy: the training record\'s section heads; Records\' bands are the Academy card', () => {
        render(
            <>
                <SectionHead as="h3" rule title="Certificates" count={4} />
                <AcademyCard title="Who is missing what" icon="fa-user-slash">body</AcademyCard>
            </>,
        );
        isAccent(head('Certificates · 4'));
        isAccent(head('Who is missing what'));
    });

    it('Alliances: the request page\'s cards are headed in the accent', () => {
        render(<><AllianceCard title="What we already know about them" icon="fa-file-shield" aside="From our own records">body</AllianceCard><AllianceCard title="Your decision" icon="fa-handshake-simple">body</AllianceCard></>);
        isAccent(head('What we already know about them'));
        isAccent(head('Your decision'));
        expect(document.querySelector('i.fa-file-shield')?.className).toMatch(ACCENT);
    });

    it('Admin console, Member reports: each lane is headed in the accent', () => {
        render(<><MemberReportsLaneHead lane="ours" count={3} /><MemberReportsLaneHead lane="app" count={2} /><MemberReportsLaneHead lane="ask" count={0} /></>);
        isAccent(head('Ours to answer'));
        isAccent(head('Looks like the app'));
        isAccent(head('Feature asks'));
    });

    it('Help: a legacy screen\'s section head', () => {
        render(<HelpSection title="Getting started">body</HelpSection>);
        isAccent(head('Getting started'));
    });
});

describe('the Wiki reader', () => {
    it('a page\'s infobox and its Linked from are headed in the accent', () => {
        const page = { id: 'p', parentPageId: null, title: 'SAR SOP', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'doctrine' as const };
        render(
            <>
                <TemplateFrame template="doctrine" page={page} detail={{ facts: [{ label: 'Net', value: 'RESCUE NET' }] } as never} stamp="Open to all members" body={null} deleteError={null} column="" />
                <LinkedFrom view={{ items: [], withheld: 0, next: null }} pages={[]} />
            </>,
        );
        isAccent(head('At a glance'));
        isAccent(head('Linked from'));
    });

    it('the home\'s cards are headed in the accent; Needs a person keeps the warn tone it names', () => {
        render(
            <>
                <HomeCardHead icon="fa-thumbs-up" label="What people use" />
                <HomeCardHead icon="fa-triangle-exclamation" label="Needs a person" tone="warn" />
            </>,
        );
        isAccent(head('What people use'));
        expect(head('Needs a person').className).toMatch(/\btext-warn\b/);
        expect(head('Needs a person').className).not.toMatch(GREY);
    });

    it('A lesson\'s Required reading card is headed in the accent, its glyph too', () => {
        render(<WikiReadingCard attrs={{ kind: 'page', id: '5a000000-0000-4000-8000-000000000001', title: 'SAR SOP', template: 'doctrine', status: 'current', minutes: 4 }} />);
        isAccent(head('Required reading'));
        expect(document.querySelector('i.fa-book-open')?.className).toMatch(ACCENT);
    });

    it("The Marketplace's cards (a listing's What they'll take, Who you're dealing with) are headed in the accent, their glyph too", () => {
        render(<><MarketCard title="What they'll take" icon="fa-coins">body</MarketCard><MarketCard title="Who you're dealing with" icon="fa-handshake">body</MarketCard></>);
        isAccent(head("What they'll take"));
        isAccent(head("Who you're dealing with"));
        expect(document.querySelector('i.fa-coins')?.className).toMatch(ACCENT);
    });
});
