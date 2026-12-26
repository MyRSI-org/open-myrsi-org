import type { BrandingConfig } from '../../../../../types';
import { brandingPayload } from './identityModel';

/**
 * Public face › Legal: the org's Terms of Service. The template, the page's explainer and the ONE payload its Save
 * sends: the server's branding blob with the terms on top, nothing else changed (the branding write replaces the blob
 * whole, so a payload of the terms alone would erase the name, the logo and the sounds).
 *
 * The template is semantic only, with no classes: the write boundary's sanitizer (sanitizeRichHtml) strips every
 * attribute bar a safe href, so what the template puts in the editor is exactly what survives Save and reaches clients.
 */
export const DEFAULT_TOS_HTML = `
<h2>1. Introduction to Services</h2>
<p>These Terms of Service ("Terms") create an agreement between you (the "Client") and the Organisation ("ORG"), a lawful emergency services and rescue organisation operating within United Empire of Earth (UEE) jurisdiction.</p>
<p>By submitting a request through the ORG Operations Portal, Discord, or in-game communication, the Client acknowledges and accepts these Terms.</p>
<p>The Organisation provides the following service categories:</p>
<ul>
  <li>Security: escort, overwatch, deterrence, patrol, asset protection</li>
  <li>Rescue: personnel recovery, medical support, extraction from hazardous environments</li>
  <li>Logistics: cargo transport, delivery, supply chain assistance, lawful salvage recovery</li>
</ul>
<p>All operations are conducted in-game only within the LIVE PU environment. Requests originating from the PTU may be denied.</p>
<h2>2. Availability and Response</h2>
<p>The Organisation operates on an on-duty personnel model. Response times may vary based on:</p>
<ul>
  <li>Member availability</li>
  <li>Operational tempo &amp; current mission load</li>
  <li>Game server stability or outages</li>
</ul>
<p>The Organisation cannot guarantee immediate response, full team availability, or successful completion of any requested task.</p>
<p>The Client acknowledges that Star Citizen is in active development, and technical issues may prevent or interrupt service at any time.</p>
<h2>3. Client Conduct Requirements</h2>
<p>The Client agrees to:</p>
<ol>
  <li>Provide accurate information when submitting a service request.</li>
  <li>Follow reasonable instructions issued by ORG Dispatch or responding personnel.</li>
  <li>Not interfere with or obstruct ORG operations.</li>
  <li>Avoid hostile or deceptive conduct.</li>
</ol>
<p>Failure to comply may result in cancellation of service, withdrawal of personnel, and/or Client blocklisting.</p>
<h2>4. Service Refusal and Termination</h2>
<p>The Organisation reserves the right to deny or terminate service when:</p>
<ul>
  <li>The client's location is inaccessible, unstable, or non-viable due to game conditions.</li>
  <li>The operational environment contains overwhelming hostile force beyond safe risk tolerance.</li>
  <li>The request is determined to be a trap, ambush, or baiting attempt.</li>
  <li>The client has engaged in piracy, griefing, harassment, or targeted attacks.</li>
  <li>The client or their organisation has previously acted with hostility toward the Organisation.</li>
</ul>
<p>The Organisation is a lawful organisation and does not support piracy, criminal activity, or griefing. Clients requesting support during the commission of an active criminal act may be denied or receive reduced assistance.</p>
<h2>5. Limitations of Service</h2>
<p>The Organisation does not guarantee:</p>
<ul>
  <li>Recovery of ship, cargo, gear, corps, or equipment</li>
  <li>Protection from criminal penalties arising from client actions</li>
  <li>Success of any escort, rescue, patrol, transport or other mission</li>
</ul>
<p>The Organisation will attempt recovery of client property when reasonable and lawful, but outcomes are not guaranteed.</p>
<h2>6. Limitations of Liability</h2>
<p>To the fullest extent permitted under UEE Civil Code, the Organisation is not liable for:</p>
<ul>
  <li>Loss of ships, vehicles, equipment, or cargo</li>
  <li>Loss of in-game currency or character reputation</li>
  <li>Character death or respawn penalties</li>
  <li>Service interruption due to game instability or server issues</li>
</ul>
<p>The Client accepts all operational risks.</p>
<h2>7. Amendments</h2>
<p>The Organisation may update or modify these Terms at any time. Continued use of the Organisation's services constitutes acceptance of the current version.</p>
<h2>8. Acknowledgement</h2>
<p>By requesting the Organisation's services, the Client confirms that they:</p>
<ul>
  <li>Have read and understood these Terms</li>
  <li>Agree to comply with all lawful instructions from ORG personnel</li>
  <li>Accept all risks associated with in-game operations</li>
</ul>
`;

/** What the page holds, on its explainer row. */
export const LEGAL_EXPLAINER = 'What clients meet: your Terms of Service, shown when they file a request and on their dashboard, and the Discord invite they are sent to.';

export interface LegalDraft {
    termsOfService: string;
}

/** The saved terms, read the one way. */
export const legalOf = (b: BrandingConfig | null | undefined): LegalDraft => ({
    termsOfService: typeof b?.termsOfService === 'string' ? b.termsOfService : '',
});

/** Save's payload: only the changed terms (the server merges them into the blob). */
export const legalPayload = (d: LegalDraft, changed: ReadonlySet<keyof LegalDraft>): Partial<BrandingConfig> =>
    brandingPayload(d, changed);
