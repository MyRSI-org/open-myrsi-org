// Client-side UI kill-switch for the Star Comms beta surfaces.
//
// STARCOMMS_UI_ENABLED shows/hides every Star Comms visual element: the portal
// integration card (key + shard URL), the tenant Optional-Features card (enable +
// provider), the portal Help guide, and the net panels in Comms
// + Operations. The integration needs a private Star Comms shard (their paid
// Premium Shard, star-comms.org/premium.html); the UI copy explains that.
//
// Set to false to hide every surface again (e.g. while reworking). The server-side
// code stays intact and is org-feature-gated regardless, so this only controls what
// the UI renders — it is not a security boundary.
export const STARCOMMS_UI_ENABLED = true;
