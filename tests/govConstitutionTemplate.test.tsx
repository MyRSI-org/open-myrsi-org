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
const { governmentTemplateOf } = await import('../lib/governmentTemplates');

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

    it('Custom and a v15 type: the same past tense, its word', () => {
        render(<ConstitutionTab governmentConfig={cfg('custom')} canAdmin={false} embedded />);
        expect(screen.getByTestId('constitution-template').textContent).toBe('Founded as Custom Government');
        cleanup();
        render(<ConstitutionTab governmentConfig={cfg('pirate_code')} canAdmin={false} embedded />);
        expect(screen.getByTestId('constitution-template').textContent).toBe('Founded as Pirate Code');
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
