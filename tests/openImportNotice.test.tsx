// 15.x had an import in Database Tools. Whoever looks for it there is told that this version has none yet, and is given no control.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
vi.mock('../contexts/useNavActions', () => ({ useNavActions: () => ({ openWiki: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('../components/views/admin/console/shell/useConsoleRead', () => ({ useConsoleRead: () => ({ read: { status: 'ok', data: { lastExportedAt: { state: 'ok', data: null } } }, retry: vi.fn() }) }));

const { default: DataPage } = await import('../components/views/admin/console/platform/DataPage');

it('says that an import is not supported yet and comes in the next release', () => {
    render(<DataPage {...({} as React.ComponentProps<typeof DataPage>)} />);
    const card = screen.getByTestId('import-not-yet');
    expect(card).toHaveTextContent('Import an org');
    expect(card).toHaveTextContent('Not supported yet.');
    expect(card).toHaveTextContent('It comes in the next release.');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(card.querySelector('input')).toBeNull();
});
