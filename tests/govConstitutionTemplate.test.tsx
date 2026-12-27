import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// The constitution page is joined by the shape it was founded as, in the past tense. F review: never the template's
// "decides" in the present (Setup can rename the type and office edits move the powers, so it could describe a government
// that does not exist). The console's page (Setup names the type) draws none.

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ refreshGovernment: async () => undefined }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined }) }));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => <div data-testid="wiki">The text</div> }));

const ConstitutionTab = (await import('../components/views/government/ConstitutionTab')).default;
const { governmentTemplateOf, governmentTypeLabel, shownGovernment } = await import('../lib/governmentTemplates');
const { constitutionPrintHtml } = await import('../components/views/government/constitution/printConstitution');

const DOC = { type: 'doc', content: [{ type: 'paragraph' }] };
const cfg = (governmentType: string | null) => ({ name: 'The Republic', constitutionContent: DOC, governmentType });

afterEach(cleanup);

describe('the constitution and the template that produced it', () => {
    it('a shipped shape: founded as it, never what the template decides (the powers may have moved since)', () => {
        render(<ConstitutionTab governmentConfig={cfg('council_elected')} canAdmin={false} embedded />);
        const card = screen.getByTestId('constitution-template');
        expect(card.textContent).toBe('Founded as Council (elected)');
        expect(card.textContent).not.toContain(governmentTemplateOf('council_elected')!.decides);
        expect(card.textContent).not.toMatch(/president|senate|veto/i);
    });

    it('a v15 type: the same past tense, its word; Custom says nothing, so it is not drawn', () => {
        render(<ConstitutionTab governmentConfig={cfg('custom')} canAdmin={false} embedded />);
        expect(screen.queryByTestId('constitution-template')).toBeNull();
        cleanup();
        render(<ConstitutionTab governmentConfig={cfg('pirate_code')} canAdmin={false} embedded />);
        expect(screen.getByTestId('constitution-template').textContent).toBe('Founded as Pirate Code');
    });

    it('the document is headed by the org\'s own name; v15\'s default "Government" is not repeated under the page\'s title', () => {
        render(<ConstitutionTab governmentConfig={cfg('council_elected')} canAdmin={false} embedded />);
        expect(screen.getByRole('article', { name: 'The Republic, constitution' })).toHaveTextContent('The Republic');
        cleanup();
        render(<ConstitutionTab governmentConfig={{ ...cfg('custom'), name: ' government ' }} canAdmin={false} embedded />);
        expect(screen.getByRole('article', { name: 'Constitution' }).textContent).not.toMatch(/government/i);
        // On paper the same: one heading, the document's.
        expect(constitutionPrintHtml('', '<p>We</p>')).toContain('<header><h1>Constitution</h1></header>');
        expect(constitutionPrintHtml('The Republic', '<p>We</p>')).toContain('<header><p>Constitution</p><h1>The Republic</h1></header>');
    });

    it('no type, or the console\'s page: no card', () => {
        render(<ConstitutionTab governmentConfig={cfg(null)} canAdmin={false} embedded />);
        expect(screen.queryByTestId('constitution-template')).toBeNull();
        cleanup();
        render(<ConstitutionTab governmentConfig={cfg('council_elected')} canAdmin inConsole />);
        expect(screen.queryByTestId('constitution-template')).toBeNull();
        expect(screen.getByTestId('constitution-document')).toBeInTheDocument();
    });
});

describe('shownGovernment: what the setup defaults leave out', () => {
    it('v15\'s defaults, whatever their case and spacing: nothing to show', () => {
        expect(shownGovernment({ name: 'Government', type: 'custom', description: 'Custom government structure' })).toEqual({ name: null, type: null, description: null });
        expect(shownGovernment({ name: ' GOVERNMENT ', type: 'custom', description: ' custom Government structure ' })).toEqual({ name: null, type: null, description: null });
        expect(shownGovernment(null)).toEqual({ name: null, type: null, description: null });
        expect(shownGovernment({ name: '', type: '', description: '  ' })).toEqual({ name: null, type: null, description: null });
    });

    it('an org\'s own words always show, a name or description that merely contains the default included', () => {
        expect(shownGovernment({ name: 'Government of Jim', type: 'pirate_code', description: 'Custom government structure, revised' }))
            .toEqual({ name: 'Government of Jim', type: 'Pirate Code', description: 'Custom government structure, revised' });
    });

    it('a mix: each is judged on its own', () => {
        expect(shownGovernment({ name: 'Government', type: 'two_chamber', description: 'Two chambers and a speaker.' })).toEqual({ name: null, type: 'Two-chamber', description: 'Two chambers and a speaker.' });
        expect(shownGovernment({ name: 'The Republic', type: 'custom', description: null })).toEqual({ name: 'The Republic', type: null, description: null });
    });

    it('the list of types in Setup still names it', () => {
        expect(governmentTypeLabel('custom')).toBe('Custom');
    });
});
