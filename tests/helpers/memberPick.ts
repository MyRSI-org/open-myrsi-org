import { fireEvent, screen } from '@testing-library/react';

/**
 * The searchable member field (components/shared/MemberPick): each row is a radio whose value is the member's id ('' for the
 * "nobody" choice). A test picks by id, and reads which id is picked ('' when nobody or nothing is).
 */
export function memberRadio(testId: string, id: number | string, root: ParentNode = document): HTMLInputElement {
    const field = root === document ? screen.getByTestId(testId) : (root as Element).querySelector(`[data-testid="${testId}"]`);
    const radio = field?.querySelector(`input[type="radio"][value="${String(id)}"]`) as HTMLInputElement | null;
    if (!radio) throw new Error(`memberRadio: no row ${String(id)} in ${testId}`);
    return radio;
}

export const pickMember = (testId: string, id: number | string, root?: ParentNode): void => { fireEvent.click(memberRadio(testId, id, root)); };

export function pickedMember(testId: string, root: ParentNode = document): string {
    const field = root === document ? screen.getByTestId(testId) : (root as Element).querySelector(`[data-testid="${testId}"]`);
    return (field?.querySelector('input[type="radio"]:checked') as HTMLInputElement | null)?.value ?? '';
}
