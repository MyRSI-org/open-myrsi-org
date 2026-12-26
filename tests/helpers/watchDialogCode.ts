import { registerDialogCode, type DialogKey, type ScreenCode } from '../../lib/screenPreload';

const KEYS: Readonly<Record<DialogKey, true>> = { triage: true, dispatch: true, eam: true, 'award-cert': true, 'award-commend': true, conduct: true, 'create-job': true, interview: true, 'ad-hoc': true, rate: true, unit: true, notice: true };

/** Which dialogs' code the controls on screen start, in order. */
export function watchDialogCode(): DialogKey[] {
    const started: DialogKey[] = [];
    registerDialogCode(Object.fromEntries((Object.keys(KEYS) as DialogKey[]).map((k) => [k, { preload: async () => { started.push(k); }, isLoaded: () => false }])) as unknown as Readonly<Record<DialogKey, ScreenCode>>);
    return started;
}
