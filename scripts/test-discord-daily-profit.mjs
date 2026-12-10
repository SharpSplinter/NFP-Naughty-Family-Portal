import assert from "node:assert/strict";
import { buildDailySummaryMessage, summaryMetricValues } from "../bot/daily-summary.mjs";

const currentPoint = {
  day: "2026-10-27",
  dailyIncome: 117_835_312,
  dailyProfit: 57_573_280,
  dailyProfitSource: "reported",
  calculatedDailyProfit: 30_090_542,
  profitReconciliationDelta: 27_482_738,
  weeklyIncome: 0,
  rating: 10,
  stockQuantity: 0,
};

const metrics = summaryMetricValues(currentPoint, [], {
  companyId: "10001",
  companyType: "Test Company",
  companyTypeId: 1,
});

assert.equal(metrics.dailyProfit, 30_090_542, "complete saved expenses take precedence over the potentially stale Torn-reported profit");
assert.equal(metrics.dailyProfitSource, "calculated");
assert.equal(metrics.reportedDailyProfit, 57_573_280, "the reported figure is retained separately from calculated profit");
assert.equal(metrics.profitReconciliationDelta, 27_482_738);

const message = buildDailySummaryMessage({
  reportingDay: "2026-10-27",
  companies: [{
    name: "Reconciliation Test",
    snapshotDay: "2026-10-27",
    previousDayAvailable: true,
    metrics,
    previousMetrics: { ...metrics, dailyProfit: 29_000_000, dailyProfitSource: "calculated", reportedDailyProfit: null, profitReconciliationDelta: null },
  }],
});

assert.match(message, /Daily profit: \$30,090,542/);
assert.match(message, /calculated from saved advertising, wages, and stock-order expenses/);
assert.match(message, /Torn-reported profit: \$57,573,280/);
assert.match(message, /difference: \$27,482,738/);

const reportedOnly = summaryMetricValues({
  dailyIncome: 1000,
  dailyProfit: 650,
  dailyProfitSource: "reported",
}, [], { companyId: "10001", companyType: "Test Company", companyTypeId: 1 });
assert.equal(reportedOnly.dailyProfit, 650, "reported profit remains the fallback when complete saved costs are unavailable");
assert.equal(reportedOnly.dailyProfitSource, "reported");

const reconstructed = summaryMetricValues({
  dailyIncome: 1000,
  dailyProfit: 650,
  calculatedDailyProfit: 650,
  dailyProfitSource: "reconstructed",
}, [], { companyId: "10001", companyType: "Test Company", companyTypeId: 1 });
assert.equal(reconstructed.dailyProfit, 650);
assert.equal(reconstructed.dailyProfitSource, "calculated", "a complete cost-based value is labelled calculated even when Torn omitted its reported profit");
assert.equal(reconstructed.reportedDailyProfit, null, "a reconstructed value must never be presented as Torn-reported profit");

console.log("Discord daily-profit reconciliation tests passed.");
