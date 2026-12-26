// The shared shape of a first-time-setup step.
//
// One rail, six steps: CLAIM → VERIFY → IDENTITY → ALERTS → FEATURES → DONE. The first two are
// pre-session (the OnboardingWizard's); the last four run as the signed-in founding admin (the
// SetupWizard's). A member's arrival is the same shell with a four-step rail. Every step is ONE
// card and ONE save: its primary action writes, then calls `onContinue`; BACK never writes
// (Baseline §E — switches save on change, multi-field cards save per card, no page save bar).
// A `.ts` sibling so the step components stay pure component files (react-refresh).

export interface SetupStepProps {
    /** Absent on the first step of a shell. */
    onBack?: () => void;
    /** Called AFTER the step's own save has landed. */
    onContinue: () => void;
    /** 0-based position on the rail, for the `STEP n OF m` eyebrow. */
    stepIndex: number;
    stepCount: number;
}

export interface RailStep {
    key: string;
    label: string;
}

/** The founding admin's rail. */
export const SETUP_STEPS = [
    { key: 'claim', label: 'CLAIM' },
    { key: 'verify', label: 'VERIFY' },
    { key: 'identity', label: 'IDENTITY' },
    { key: 'alerts', label: 'ALERTS' },
    { key: 'features', label: 'FEATURES' },
    { key: 'done', label: 'DONE' },
] as const satisfies ReadonlyArray<RailStep>;

export type SetupStepKey = typeof SETUP_STEPS[number]['key'];

/** A new member's rail: Discord is already done when they arrive. */
export const MEMBER_STEPS = [
    { key: 'discord', label: 'DISCORD' },
    { key: 'handle', label: 'RSI HANDLE' },
    { key: 'verify', label: 'VERIFY' },
    { key: 'in', label: 'YOU’RE IN' },
] as const satisfies ReadonlyArray<RailStep>;

export type MemberStepKey = typeof MEMBER_STEPS[number]['key'];

/** The `STEP n OF m` eyebrow, one place. */
export const stepEyebrow = (stepIndex: number, stepCount: number): string => `STEP ${stepIndex + 1} OF ${stepCount}`;
