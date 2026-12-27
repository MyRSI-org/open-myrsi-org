// The number of a partner. Import-free.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPartnerId = (raw: unknown): raw is string => typeof raw === 'string' && UUID.test(raw);
