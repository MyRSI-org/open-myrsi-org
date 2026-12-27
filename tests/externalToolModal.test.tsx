import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { ExternalTool, ToolAudienceOption } from '../types';

// =============================================================================
// The link editor: everyone, or one permission picked by its words
// =============================================================================
// What the save sends is one value. The tier checkboxes are gone. A value nobody can read opens on the editors' permission, which is
// what the row already does, so a save cannot widen it by accident. A catalogue that cannot be read says so and keeps the link's value.

const h = vi.hoisted(() => ({
    add: vi.fn(async (_d: unknown) => undefined),
    update: vi.fn(async (_d: unknown) => undefined),
    list: vi.fn(async (): Promise<unknown[]> => []),
}));
// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ addExternalTool: h.add, updateExternalTool: h.update, externalTools: [], listToolAudiences: h.list }),
}));

import ExternalToolModal from '../components/modals/ExternalToolModal';

const CATALOGUE: ToolAudienceOption[] = [
    { name: 'admin:config:tools', words: 'Manage External Tools', category: 'System' },
    { name: 'request:dispatch', words: 'Dispatch Units', category: 'Requests' },
];
const link = (audience: string[], audienceWords = 'x'): ExternalTool => ({ id: 3, title: 'Erkul', description: 'Loadouts', url: 'https://www.erkul.games', icon: 'fa-solid fa-ship', audience, audienceWords });
const everyone = () => screen.getByRole('radio', { name: 'Everyone' });
const onePermission = () => screen.getByRole('radio', { name: 'One permission' });
const picker = () => screen.queryByRole('combobox', { name: 'Permission' }) as HTMLSelectElement | null;
const open = (tool?: ExternalTool) => render(<ExternalToolModal isOpen onClose={vi.fn()} tool={tool} />);
const saveNew = () => {
    fireEvent.change(screen.getByPlaceholderText('e.g., Coriolis Ship Builder'), { target: { value: 'Erkul' } });
    fireEvent.change(screen.getByPlaceholderText('https://coriolis.io'), { target: { value: 'https://www.erkul.games' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., fa-solid fa-ship'), { target: { value: 'fa-solid fa-ship' } });
    fireEvent.change(screen.getByPlaceholderText('A tool for theorycrafting ship builds.'), { target: { value: 'Loadouts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add link' }));
};

beforeEach(() => {
    h.add.mockClear();
    h.update.mockClear();
    h.list.mockReset().mockResolvedValue(CATALOGUE);
});
afterEach(cleanup);

describe('the words', () => {
    it('a new link says New link and Add link, an existing one Edit link, and "tool" is not the word anywhere', () => {
        open();
        expect(screen.getByRole('heading', { name: 'New link' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add link' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Create|External Tool|Resource Management/);
        cleanup();
        open(link(['everyone'], 'Everyone'));
        expect(screen.getByRole('heading', { name: 'Edit link' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    });
});

describe('a save the writer refuses', () => {
    const WORDS = "made:up is no longer a permission and can't be a link's audience. Choose who sees it.";

    it("a link whose permission left the catalogue opens on it, will not save, and says the writer's words; the dialog stays", async () => {
        const onClose = vi.fn();
        h.update.mockRejectedValueOnce(new Error(`${WORDS} (ref: abc123)`));
        render(<ExternalToolModal isOpen onClose={onClose} tool={link(['made:up'], 'made:up')} />);
        await waitFor(() => expect(picker()?.value).toBe('made:up'));
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toBe(WORDS);
        expect(onClose).not.toHaveBeenCalled();
        // Choosing another and saving again clears it and closes.
        fireEvent.click(everyone());
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a failure with no words of its own says the link was not saved', async () => {
        h.add.mockRejectedValueOnce(new Error(''));
        open();
        saveNew();
        expect(await screen.findByRole('alert')).toHaveTextContent('Link not saved. Try again.');
    });
});

describe('the audience', () => {
    it('a new link opens on Everyone, with no permission picker and no tier in sight, and saves one value', async () => {
        open();
        expect(everyone()).toBeChecked();
        expect(picker()).toBeNull();
        for (const tier of ['Member', 'Dispatcher', 'Admin', 'Client']) expect(screen.queryByText(tier)).toBeNull();
        saveNew();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect((h.add.mock.calls[0][0] as ExternalTool).audience).toEqual(['everyone']);
    });

    it('one permission is picked by its words, and saves its name', async () => {
        open();
        fireEvent.click(onePermission());
        await waitFor(() => expect(screen.getByRole('option', { name: 'Dispatch Units' })).toBeInTheDocument());
        fireEvent.change(picker() as HTMLSelectElement, { target: { value: 'request:dispatch' } });
        saveNew();
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect((h.add.mock.calls[0][0] as ExternalTool).audience).toEqual(['request:dispatch']);
    });

    it("an existing link opens on its own value", async () => {
        open(link(['request:dispatch'], 'Dispatch Units'));
        expect(onePermission()).toBeChecked();
        await waitFor(() => expect(picker()?.value).toBe('request:dispatch'));
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect((h.update.mock.calls[0][0] as ExternalTool).audience).toEqual(['request:dispatch']);
    });

    it('a value nobody can read opens on the editors, never on Everyone: a save cannot widen it by accident', async () => {
        open(link(['Member', 'Admin'], 'Link editors only'));
        expect(everyone()).not.toBeChecked();
        await waitFor(() => expect(picker()?.value).toBe('admin:config:tools'));
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect((h.update.mock.calls[0][0] as ExternalTool).audience).toEqual(['admin:config:tools']);
    });

    it('a catalogue that cannot be read says so, and the link keeps its value', async () => {
        h.list.mockReset().mockRejectedValue(new Error('nope'));
        open(link(['request:dispatch'], 'Dispatch Units'));
        expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load permissions. Reopen to select another.");
        expect(picker()?.value).toBe('request:dispatch');
        expect(screen.getByRole('option', { name: 'Dispatch Units' })).toBeInTheDocument();
    });

    it('a member who chooses Everyone after a permission saves everyone', async () => {
        open(link(['request:dispatch'], 'Dispatch Units'));
        fireEvent.click(everyone());
        expect(picker()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect((h.update.mock.calls[0][0] as ExternalTool).audience).toEqual(['everyone']);
    });
});
