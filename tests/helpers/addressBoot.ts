import { vi, expect } from 'vitest';
import { waitFor } from '@testing-library/react';

/**
 * AddressableRecords (components/layout/AddressableRecords.tsx) settles its boot read a render after the first paint
 * (`bootDone`), and in that commit the boot paint REPLACES the entry the browser is on, then Back starts being listened
 * for. A test that pushes an entry of its own once the screen reads right, but before that commit, has its entry
 * overwritten by the boot's address, so its Back lands on the boot's page: a race the machine's load decides (CI on
 * 6fdd3f4c and on 5e54d6b3). Call before render; await what it returns before the test's own pushState.
 */
export function bootSettled(): () => Promise<void> {
    const spy = vi.spyOn(window, 'addEventListener');
    return async () => {
        try {
            await waitFor(() => expect(spy).toHaveBeenCalledWith('popstate', expect.any(Function)));
        } finally {
            spy.mockRestore();
        }
    };
}
