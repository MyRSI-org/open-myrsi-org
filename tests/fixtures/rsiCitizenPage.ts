/**
 * A citizen page in the shape robertsspaceindustries.com serves at /citizens/<handle> (the profile's public view), cut to
 * the blocks that matter to the ownership proof: the page chrome, the profile's left column (handle, title), the main
 * organisation (its name and the member's rank title, both written by the RSI org's leaders, not the citizen), and the
 * right column's entries, the Bio among them (`<div class="entry bio">`, a label and a value). Text anybody writes is
 * escaped on the page, as RSI escapes it.
 */
export interface CitizenPageParts {
    handle?: string;
    bio?: string | null;
    orgName?: string;
    orgRank?: string;
    location?: string;
    /** Inside the page's <head>, e.g. a meta description that quotes the bio. */
    head?: string;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function citizenPage(parts: CitizenPageParts = {}): string {
    const handle = parts.handle ?? 'Mira_Vaunt';
    const bio = parts.bio === undefined ? 'Hauler out of Area18.' : parts.bio;
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${esc(handle)} | Roberts Space Industries</title>
  ${parts.head ?? ''}
</head>
<body class="citizen">
  <div id="contentbody">
    <div class="profile-content overview-content clearfix">
      <div class="box-content profile-wrapper clearfix">
        <div class="inner-bg clearfix">
          <div class="profile left-col">
            <span class="title">Profile</span>
            <div class="inner clearfix">
              <div class="thumb"><img src="/media/avatar.jpg" /></div>
              <div class="info">
                <p class="entry"><strong class="value">${esc(handle)}</strong></p>
                <p class="entry"><span class="label">Handle name</span><strong class="value">${esc(handle)}</strong></p>
                <p class="entry"><span class="icon"><img src="/media/badge.png"/></span><span class="value">Civilian</span></p>
              </div>
            </div>
          </div>
          <div class="main-org right-col visibility-V">
            <span class="title">Main organization</span>
            <div class="inner clearfix">
              <div class="info">
                <p class="entry"><a href="/orgs/TESTORG" class="value">${esc(parts.orgName ?? 'Test Haulers')}</a></p>
                <p class="entry"><span class="label">Spectrum Identification (SID)</span><strong class="value">TESTORG</strong></p>
                <p class="entry"><span class="label">Organization rank</span><strong class="value">${esc(parts.orgRank ?? 'Deckhand')}</strong></p>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="left-col">
        <div class="inner">
          <p class="entry"><span class="label">Enlisted</span><strong class="value">Jan 1, 2020</strong></p>
          <p class="entry"><span class="label">Location</span><strong class="value">${esc(parts.location ?? 'Stanton')}</strong></p>
        </div>
      </div>
      <div class="right-col">
        <div class="inner">
          ${bio === null ? '' : `<div class="entry bio">
            <span class="label">Bio</span>
            <div class="value">
              ${esc(bio).replace(/\n/g, '<br />')}
            </div>
          </div>`}
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
