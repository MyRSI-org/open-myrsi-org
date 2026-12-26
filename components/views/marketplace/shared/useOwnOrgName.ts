import { useConfig } from '../../../../contexts/ConfigContext';

/** Our org's name, as its branding says it: the reads call our own org `own` and never send its name. */
export function useOwnOrgName(): string {
    const { brandingConfig } = useConfig();
    const name = brandingConfig?.name?.trim();
    return name ? name : 'Our org';
}
