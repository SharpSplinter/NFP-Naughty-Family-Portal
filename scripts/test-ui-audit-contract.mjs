import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");
const company = read("src/components/floor/floor-app.tsx");
const adminPanel = read("src/components/floor/admin-panel.tsx");
const adminStyles = read("src/styles.css");
const portal = read("src/components/portal/workspaces.tsx");
const portalStyles = read("src/components/portal/workspaces.css");
const discordDm = read("src/components/portal/discord-dm-settings.tsx");
const responsiveStyles = read("src/components/portal/responsive-overrides.css");
const stagingResponsive = read("scripts/test-staging-responsive.mjs");
const organizationPanel = read("src/components/floor/organization-admin-panel.tsx");
const trainingCalculator = read("src/components/portal/training-calculator.tsx");
const christmas = read("src/components/portal/christmas-town.tsx");
const seasonalAudit = read("scripts/playwright-seasonal-audit.mjs");

assert.ok(company.includes('label: "Faction/Company Rankings"'), "Company Rankings navigation must use the approved Faction/Company Rankings label.");
assert.ok(company.includes('activeView === "faction-rankings" ? "Faction/Company Rankings"'), "Company Rankings page heading must use the approved label.");
assert.ok(!company.includes('"Faction Rankings"'), "The old Company workspace heading must not remain.");

assert.ok(adminPanel.includes('className="admin-refresh-endpoint-grid"'), "Admin endpoint options must use their dedicated grid.");
assert.ok(adminPanel.includes('className="admin-refresh-endpoint-option"'), "Admin endpoint cards must not reuse the generic three-column setting row.");
assert.match(adminStyles, /\.admin-refresh-endpoint-grid\s*\{[^}]*repeat\(auto-fit/i, "Admin endpoint grid must responsively use the available panel width.");
assert.match(adminStyles, /\.admin-refresh-endpoint-option\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*20px/i, "Admin endpoint cards must use a text-plus-checkbox two-column layout.");

const activityStart = portal.indexOf("function FactionActivityFeed");
const activityEnd = portal.indexOf("function FactionCompanyDirectory", activityStart);
assert.ok(activityStart >= 0 && activityEnd > activityStart, "Faction Activity component must remain present.");
const activity = portal.slice(activityStart, activityEnd);
assert.ok(activity.includes("isFallenFactionStatus"), "Faction Activity UI must defensively recognize the exact Fallen status.");
assert.ok(activity.includes("visibleInactivityMembers"), "Fallen members must be excluded from the member selector and inactivity data.");
assert.ok(activity.includes("visibleMemberProfile"), "Fallen member profiles must not be rendered.");
assert.ok(activity.includes("visibleEvents"), "Fallen members' activity events must not be rendered.");
assert.ok(activity.includes('const query = "?days=" + requestedRangeDays'), "The history selector must request the chosen range from the activity API.");
assert.ok(activity.includes('const activityRequestSequence = useRef(0)'), "Activity range requests must have an ordering guard.");
assert.ok(activity.includes('cache: "no-store"'), "Activity range changes must not reuse a cached response.");
assert.ok(activity.includes('signal,') && activity.includes('return () => controller.abort()'), "Obsolete activity range requests must be cancelled.");
assert.ok(activity.includes('requestId !== activityRequestSequence.current'), "A late activity response must not overwrite the newest selected range.");
assert.ok(activity.includes('result.historyRangeDays !== requestedRangeDays || result.samplingIntervalHours !== expectedSamplingIntervalHours'), "The UI must reject responses whose range or sample spacing does not match the selection.");
assert.ok(activity.includes('activityRequestSequence.current += 1; setPayload(null); setRangeDays(nextRangeDays)'), "Changing the history range must immediately discard the prior range's displayed data.");
assert.ok(activity.includes("payload?.memberTrend.points ?? []"), "The inactivity trend must render every point returned for the selected range and sampling interval.");
assert.ok(!activity.includes("memberTrend.points.slice(-24)"), "The inactivity trend must not silently discard history beyond the latest 24 samples.");
assert.ok(activity.includes("Showing all {trendPoints.length} returned observations for this range"), "The trend footnote must confirm the complete selected range is displayed.");
assert.match(portalStyles, /\.faction-inactivity-history-scroll\s*\{[^}]*max-height:\s*min\(34rem,\s*60vh\)[^}]*overflow-y:\s*auto/i, "The full inactivity history must remain accessible in a bounded, scrollable region.");
assert.ok(activity.includes("events.slice(0, visibleEventCount)"), "Activity timeline must progressively render a bounded number of rows.");
assert.ok(activity.includes("Show 50 more events"), "Activity timeline must provide access to the remaining filtered events.");
assert.ok(!activity.includes('<header className="module-topbar">'), "Faction Activity must not render a duplicate portal header.");

assert.ok(portal.includes('className="settings-section-nav"'), "Settings must include section jump navigation.");
for (const id of ["api-key", "company-connections", "data-preferences", "private-live", "halloween", "christmas", "gym", "sessions"]) {
  assert.ok(portal.includes('id="settings-' + id + '"'), "Settings section target must exist: " + id);
}
assert.ok(portal.includes('id="settings-sessions" className="settings-card settings-card-wide"'), "Sessions & access must use the full Settings grid width.");
assert.ok(portal.includes("faction-stats-captured-at"), "Faction totals must visually distinguish the snapshot timestamp.");

assert.ok(christmas.includes("christmas-town-pot-item-card"), "Christmas Town deposited/won pot items must use item cards.");
assert.ok(christmas.includes("christmas-town-item-card"), "Christmas Town received items must use item cards.");
assert.ok(christmas.includes("ESTIMATED MINIMUM VALUE"), "Partial price coverage must be labeled as an estimated minimum.");
assert.ok(christmas.includes("PARTIAL HISTORY ·"), "Christmas Town must disclose incomplete history.");
assert.ok(portalStyles.includes(".christmas-town-name-list > div"), "Currency and coupon breakdowns must be styled as cards.");
assert.ok(portalStyles.includes(".christmas-town-pot-item-card"), "Pot breakdown cards must have dedicated responsive styling.");
assert.ok(portalStyles.includes(".christmas-town-item-card"), "Received item cards must have dedicated responsive styling.");

assert.ok(company.includes('className="company-employee-table"'), "Company employee table must carry its responsive/sticky identifier class.");
assert.ok(company.includes("overview-star-income-grid"), "Company star-income metrics must use the refined card grid.");
assert.ok(adminStyles.includes(".admin-subpanel .admin-table th"), "Admin table typography must be refined consistently.");
assert.ok(adminStyles.includes(".portal-feature-status.planned"), "Planned feature status must remain visually distinct.");

assert.ok(seasonalAudit.includes("halloween-historical-year.png"), "Seasonal visual audit must capture the selected Halloween historical year.");


assert.ok(portal.includes('href="#settings-discord-dm">Discord DMs</a>'), "Settings Jump to navigation must include a direct Discord DMs link.");
assert.ok(discordDm.includes('id="settings-discord-dm"'), "The Discord DM settings card must expose the matching jump target.");

const keyBuilderUrl = company.match(/href="(https:\/\/www\.torn\.com\/preferences\.php#[^"]+)"/)?.[1] ?? "";
assert.ok(keyBuilderUrl, "The Torn key-builder link must remain available.");
const keyBuilderQuery = keyBuilderUrl.split("#tab=api?")[1] ?? "";
const keySelections = new URLSearchParams(keyBuilderQuery);
const hasKeySelection = (scope, value) => (keySelections.get(scope) ?? "").split(",").includes(value);
const assertSelections = (scope, selections) => {
  for (const selection of selections) {
    assert.ok(hasKeySelection(scope, selection), "Portal member-key builder must include " + scope + " selection: " + selection);
  }
};
assertSelections("user", ["basic", "competition", "discord", "faction", "hof", "icons", "job", "jobpoints", "personalstats", "profile", "properties", "property", "search", "snapshot", "bars", "calendar", "cooldowns", "equipment", "gym", "halloween", "organizedcrime", "organizedcrimes", "perks", "refills", "workstats", "attacks", "battlestats", "events", "networth", "newevents", "log"]);
assertSelections("company", ["companies", "employees", "profile", "search", "snapshot", "applications", "news", "stock", "detailed"]);
assertSelections("faction", ["basic", "chain", "chainreport", "chains", "hof", "members", "rankedwarreport", "rankedwars", "search", "snapshot", "warfareranked", "wars", "applications", "crime", "crimeexp", "crimes", "headlines", "news", "positions", "revives", "revivesfull", "stats", "upgrades", "attacks", "attacksfull", "balance", "contributors", "ochistory", "reports", "armorynews", "crimenews", "mainnews", "membershipnews", "attacknews", "donations", "fundsnews"]);
assertSelections("market", ["auctionhouse", "auctionhouselisting", "bazaar", "itemhistory", "itemmarket", "pointshistory", "pointsmarket", "properties", "rentals"]);
assertSelections("property", ["property"]);
assertSelections("racing", ["cars", "carupgrades", "race", "races", "records", "tracks"]);
assertSelections("torn", ["items", "bank", "bounties", "calendar", "companies", "competition", "crimes", "factionhof", "factiontree", "gyms", "halloween", "headlines", "hof", "itemdetails", "itemmods", "itemstats", "logcategories", "logtypes", "medals", "organisedcrimes", "organizedcrimes", "properties", "rankedwartemplates", "rockpaperscissors", "stats", "stocks", "subcrimes", "chainreport", "elimination", "eliminationteam", "rankedwarreport", "rankedwars"]);

assert.ok(company.includes('import "../portal/responsive-overrides.css"'), "The shared responsive stylesheet must be loaded by the portal shell.");
assert.ok(responsiveStyles.includes(".company-employee-table tbody td:nth-child(13)::before"), "The responsive employee roster must label every field in card mode.");
assert.ok(responsiveStyles.includes("min-width: 0 !important"), "The responsive employee roster must override the desktop table minimum width.");
assert.ok(responsiveStyles.includes("clamp(1500px, 88vw, 4200px)"), "The company dashboard content width must scale on ultra-wide screens.");
assert.ok(responsiveStyles.includes("max-width: min(88vw, 4200px)"), "Portal modules must use fluid ultra-wide content widths.");
assert.ok(responsiveStyles.includes(".christmas-town-module .christmas-town-collection") && responsiveStyles.includes(".halloween-panel"), "Holiday pages must have event-specific visual accents.");
assert.ok(responsiveStyles.includes(".tc-layout"), "Training Calculator must use the shared ultra-wide content width.");
assert.ok(responsiveStyles.includes(".faction-weekly-summary"), "Faction / Weekly Rankings must use the shared ultra-wide content width.");
assert.ok(seasonalAudit.includes("width: 7680"), "Seasonal Playwright audit must include an 8K viewport.");
assert.ok(stagingResponsive.includes("width: 7680"), "Authenticated workspace responsive audit must include an 8K viewport.");


assert.ok(responsiveStyles.includes(".faction-all-rankings .ranking-table"), "Company cross-type rankings must use a wrapped, responsive table.");
assert.ok(responsiveStyles.includes(".insights-workspace .executive-grid"), "Executive Overview widgets must stay within the page width.");

console.log("UI audit implementation contracts passed.");


assert.ok(portal.includes("sortedHistoryMembers"), "Detailed weekly analysis must explicitly sort the complete historical member report.");
assert.ok(portal.includes("left.rank - right.rank"), "Historical weekly member rows must be displayed from rank #1 upward.");
assert.ok(portal.includes("all {sortedHistoryMembers.length.toLocaleString()} report members"), "Detailed analysis must disclose all historical report rows without a top-100 limit.");
assert.ok(portal.includes("void loadHistoryComparison()") && !portal.includes("Load report ↗"), "Historical report and week-to-week comparison must load automatically without a manual Load report button.");
assert.ok(company.includes("CURRENT STAR RETENTION GAP") && company.includes("currentStarProgress.currentStarGap"), "Company Star Gap must display the weekly-income shortfall to retain the current star level.");
assert.ok(organizationPanel.includes("/api/organization/export?format=") && organizationPanel.includes("Export Data"), "Organization administration must expose real faction/alliance CSV and JSON exports.");
assert.ok(trainingCalculator.includes("/api/me/training-calibration") && trainingCalculator.includes("Calibration saved to your Torn account."), "Happy calibration corrections must persist to the member's account.");
assert.ok(company.includes('key: "training-calibration"'), "Personal Import / Export must include Training Calculator calibration data.");
