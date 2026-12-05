import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDailySummaryMessage,
  calculateRankingMetrics,
  isDailySummaryDue,
  isDuringQuietHours,
  previousReportingDay,
  reportingDayAt,
  summaryMetricValues,
} from "./daily-summary.mjs";

test("Torn reporting day rolls over at 18:00 UTC and summary retries remain eligible through quiet hours", () => {
  assert.equal(reportingDayAt("2026-10-20T17:59:59.000Z"), "2026-10-19");
  assert.equal(reportingDayAt("2026-10-20T18:00:00.000Z"), "2026-10-20");
  assert.equal(isDailySummaryDue("2026-10-20T18:19:59.000Z"), false);
  assert.equal(isDailySummaryDue("2026-10-20T18:20:00.000Z"), true);
  assert.equal(isDailySummaryDue("2026-10-20T23:20:00.000Z"), true);
  assert.equal(isDailySummaryDue("2026-10-21T00:20:00.000Z"), true);
  assert.equal(isDailySummaryDue("2026-10-21T08:20:00.000Z"), true);
  assert.equal(reportingDayAt("2026-10-21T08:20:00.000Z"), "2026-10-20");
  assert.equal(isDailySummaryDue("2026-10-21T17:59:59.000Z"), true);
  assert.equal(isDailySummaryDue("2026-10-21T18:00:00.000Z"), false);
  assert.equal(isDailySummaryDue("2026-10-21T18:19:59.000Z"), false);
  assert.equal(isDailySummaryDue("2026-10-21T18:20:00.000Z"), true);
  assert.equal(previousReportingDay("2026-10-20"), "2026-10-19");
});

test("ranking uses same-type rows while next-star gap uses the saved global income benchmark", () => {
  const rankings = [
    { companyId: "self", companyType: "Oil Rig", companyTypeId: 28, starRating: 5, weeklyIncome: 700 },
    { companyId: "ahead", companyType: "Oil Rig", companyTypeId: 28, starRating: 5, weeklyIncome: 900 },
    { companyId: "other", companyType: "Casino", companyTypeId: 7, starRating: 9, weeklyIncome: 100 },
  ];
  const buffers = [
    { companyTypeId: 28, companyType: "Oil Rig", starRating: 5, minWeeklyIncome: 500, maxWeeklyIncome: 900, companyCount: 4 },
    { companyTypeId: 28, companyType: "Oil Rig", starRating: 6, minWeeklyIncome: 950, maxWeeklyIncome: 1100, companyCount: 3 },
    { companyTypeId: 7, companyType: "Casino", starRating: 10, minWeeklyIncome: 100, maxWeeklyIncome: 500, companyCount: 2 },
  ];
  assert.deepEqual(calculateRankingMetrics({
    companyId: "self", companyType: "Oil Rig", companyTypeId: 28, weeklyIncome: 700, starLevel: 5,
  }, rankings, buffers), { companyRank: 2, starIncomeGap: 250 });
});

test("daily Torn snapshot benchmark calculates a 9-to-10-star gap even when daily rankings contain no 10-star peer", () => {
  const rankings = [
    { companyId: "self", companyType: "Oil Rig", companyTypeId: 28, starRating: 9, weeklyIncome: 149290856 },
  ];
  const buffers = [
    { companyTypeId: 28, companyType: "Oil Rig", starRating: 9, minWeeklyIncome: 120000000, maxWeeklyIncome: 166000000, companyCount: 12 },
    { companyTypeId: 28, companyType: "Oil Rig", starRating: 10, minWeeklyIncome: 160000000, maxWeeklyIncome: 210000000, companyCount: 5 },
    { companyTypeId: 7, companyType: "Casino", starRating: 10, minWeeklyIncome: 100000000, maxWeeklyIncome: 130000000, companyCount: 8 },
  ];
  assert.deepEqual(calculateRankingMetrics({
    companyId: "self", companyType: "Oil Rig", companyTypeId: 28, weeklyIncome: 149290856, starLevel: 9,
  }, rankings, buffers), { companyRank: 1, starIncomeGap: 10709144 });
});

test("next-star gap stays unavailable when the daily global benchmark has no higher star level for the company type", () => {
  const buffers = [
    { companyTypeId: 28, companyType: "Oil Rig", starRating: 9, minWeeklyIncome: 120000000, maxWeeklyIncome: 166000000, companyCount: 12 },
  ];
  assert.equal(calculateRankingMetrics({
    companyId: "self", companyType: "Oil Rig", companyTypeId: 28, weeklyIncome: 149290856, starLevel: 9,
  }, [], buffers).starIncomeGap, null);
});

test("metric history remains unknown instead of treating a missing snapshot as zero", () => {
  const values = summaryMetricValues(null, [], { companyId: "1", companyType: "Oil Rig", companyTypeId: 28 });
  assert.equal(values.dailyIncome, null);
  assert.equal(values.dailyProfit, null);
  assert.equal(values.stockQuantity, null);
  assert.equal(values.companyRank, null);
});

test("single daily message includes each requested metric and prior-day direction", () => {
  const message = buildDailySummaryMessage({
    reportingDay: "2026-10-20",
    companies: [{
      name: "Example Oil",
      snapshotDay: "2026-10-20",
      previousDayAvailable: true,
      metrics: { dailyIncome: 150, dailyProfit: 70, starLevel: 6, starIncomeGap: 200, companyRank: 12, stockQuantity: 900 },
      previousMetrics: { dailyIncome: 100, dailyProfit: 90, starLevel: 5, starIncomeGap: 250, companyRank: 18, stockQuantity: 800 },
    }],
  });
  for (const expected of [
    "DAILY COMPANY SUMMARY", "Daily income: $150", "gained $50 vs prior day",
    "Daily profit: $70", "lost $20 vs prior day", "Star level: 6 ★",
    "gained 1 star level", "Income gap to next star: $200", "gap narrowed by $50",
    "Company rank: #12", "gained 6 places", "Stock quantity: 900", "gained 100 units",
  ]) assert.ok(message.includes(expected), `expected summary to include: ${expected}`);
  assert.ok(message.length <= 1900);
});

test("rank improvements and losses are reported in the correct direction", () => {
  const message = buildDailySummaryMessage({
    reportingDay: "2026-10-20",
    companies: [{
      name: "Rank Shift",
      previousDayAvailable: true,
      metrics: { companyRank: 25, starIncomeGap: 300 },
      previousMetrics: { companyRank: 20, starIncomeGap: 200 },
    }],
  });
  assert.ok(message.includes("lost 5 places"));
  assert.ok(message.includes("gap widened by $100"));
});

test("no prior value is reported as unavailable, not zero", () => {
  const message = buildDailySummaryMessage({
    reportingDay: "2026-10-20",
    companies: [{
      name: "New company",
      metrics: { dailyIncome: 123 },
      previousMetrics: {},
      previousDayAvailable: false,
    }],
  });
  assert.ok(message.includes("Daily income: $123"));
  assert.ok(message.includes("change unavailable (prior-day value missing)"));
  assert.ok(message.includes("Prior-day comparison unavailable"));
});

test("maximum star level marks next-star gap as not applicable", () => {
  const message = buildDailySummaryMessage({
    reportingDay: "2026-10-20",
    companies: [{
      name: "Maximum Stars",
      previousDayAvailable: true,
      metrics: { dailyIncome: 100, dailyProfit: 50, starLevel: 10, starIncomeGap: null, companyRank: 1, stockQuantity: 200 },
      previousMetrics: { dailyIncome: 100, dailyProfit: 50, starLevel: 10, starIncomeGap: null, companyRank: 1, stockQuantity: 200 },
    }],
  });
  assert.ok(message.includes("Income gap to next star: N/A (maximum star level) | no change vs prior day"));
});


test("daily summary respects account quiet hours across midnight and IANA time zones", () => {
  const preferences = { quietHoursEnabled: true, quietHoursStart: "22:00", quietHoursEnd: "08:00", timezone: "America/New_York" };
  assert.equal(isDuringQuietHours(preferences, "2026-10-20T02:00:00.000Z"), true); // 22:00 EDT
  assert.equal(isDuringQuietHours(preferences, "2026-10-20T14:00:00.000Z"), false); // 10:00 EDT
  assert.equal(isDuringQuietHours({ ...preferences, quietHoursEnabled: false }, "2026-10-20T02:00:00.000Z"), false);
  assert.equal(isDuringQuietHours({ ...preferences, quietHoursStart: "08:00", quietHoursEnd: "08:00" }, "2026-10-20T02:00:00.000Z"), false);
});

console.log("PASS daily company summary: reporting-day boundary, delay, rank math, metric deltas, and missing-data handling.");
