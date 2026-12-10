const isFiniteNumber = value => typeof value === "number" && Number.isFinite(value);

export function reportingDayAt(value = new Date()) {
  const timestamp = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new TypeError("A valid date is required.");
  // Torn company reporting days roll over at 18:00 UTC.
  return new Date(timestamp - 18 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function previousReportingDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new TypeError("A reporting day must be YYYY-MM-DD.");
  const timestamp = Date.parse(String(day) + "T12:00:00.000Z");
  if (!Number.isFinite(timestamp)) throw new TypeError("A valid reporting day is required.");
  return new Date(timestamp - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isDailySummaryDue(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  // Each Torn reporting day runs 18:00 UTC to 18:00 UTC the next day.
  // Start polling 20 minutes into that window, then keep hourly retries
  // eligible through the remainder of the same reporting day (including
  // overnight) so quiet-hours deferrals do not wait for the next rollover.
  const minutesIntoReportingDay = (date.getUTCHours() * 60 + date.getUTCMinutes() - 18 * 60 + 24 * 60) % (24 * 60);
  return minutesIntoReportingDay >= 20;
}

export function calculateRankingMetrics(company, rankingRows, starIncomeBuffers = []) {
  const weeklyIncome = isFiniteNumber(company?.weeklyIncome) ? company.weeklyIncome : null;
  const starLevel = isFiniteNumber(company?.starLevel) ? company.starLevel : null;

  const sameType = row => {
    if (!row || typeof row !== "object") return false;
    const targetId = company?.companyTypeId;
    const rowId = row.companyTypeId ?? row.company_type_id ?? row.typeId;
    if (targetId != null && rowId != null) return String(targetId) === String(rowId);
    const targetName = String(company?.companyType ?? "").trim().toLocaleLowerCase();
    const rowName = String(row.companyType ?? row.company_type ?? row.typeName ?? "").trim().toLocaleLowerCase();
    return Boolean(targetName && rowName && targetName === rowName);
  };

  const peers = Array.isArray(rankingRows)
    ? rankingRows.filter(row => sameType(row) && isFiniteNumber(row.weeklyIncome ?? row.weekly_income))
    : [];
  let companyRank = null;
  if (weeklyIncome !== null && peers.length > 0) {
    companyRank = 1 + peers.filter(row =>
      String(row.companyId ?? row.company_id) !== String(company.companyId) &&
      Number(row.weeklyIncome ?? row.weekly_income) > weeklyIncome
    ).length;
    if (!peers.some(row => String(row.companyId ?? row.company_id) === String(company.companyId))) {
      // The current company is still rankable when it is missing from the cached list.
      companyRank = 1 + peers.filter(row => Number(row.weeklyIncome ?? row.weekly_income) > weeklyIncome).length;
    }
  }

  let starIncomeGap = null;
  if (weeklyIncome !== null && starLevel !== null && Array.isArray(starIncomeBuffers)) {
    const targetId = company?.companyTypeId == null ? null : Number(company.companyTypeId);
    const targetName = String(company?.companyType ?? "").trim().toLocaleLowerCase();
    const matchingBuffers = starIncomeBuffers.filter(row => {
      if (!row || typeof row !== "object") return false;
      if (targetId !== null && Number.isFinite(targetId) && targetId > 0) {
        return Number(row.companyTypeId ?? row.company_type_id) === targetId;
      }
      const rowName = String(row.companyType ?? row.company_type ?? "").trim().toLocaleLowerCase();
      return Boolean(targetName && rowName && targetName === rowName);
    });
    const nextStar = matchingBuffers
      .filter(row => isFiniteNumber(row.starRating ?? row.star_rating) &&
        Number(row.starRating ?? row.star_rating) > starLevel &&
        isFiniteNumber(row.minWeeklyIncome ?? row.min_weekly_income))
      .sort((a, b) => Number(a.starRating ?? a.star_rating) - Number(b.starRating ?? b.star_rating))[0] ?? null;
    if (nextStar) {
      starIncomeGap = Math.max(0, Number(nextStar.minWeeklyIncome ?? nextStar.min_weekly_income) - weeklyIncome);
    }
  }
  return { companyRank, starIncomeGap };
}

const money = value => isFiniteNumber(value)
  ? "$" + Math.round(value).toLocaleString("en-US")
  : "Not available";
const quantity = value => isFiniteNumber(value)
  ? Math.round(value).toLocaleString("en-US")
  : "Not available";

function movement(metric, current, previous) {
  if (!isFiniteNumber(current) || !isFiniteNumber(previous)) return "change unavailable (prior-day value missing)";
  const delta = current - previous;
  if (delta === 0) return "no change vs prior day";
  const amount = Math.abs(delta);
  if (metric === "starLevel") return delta > 0
    ? `gained ${amount} star level${amount === 1 ? "" : "s"} vs prior day`
    : `lost ${amount} star level${amount === 1 ? "" : "s"} vs prior day`;
  if (metric === "companyRank") return delta < 0
    ? `gained ${amount} place${amount === 1 ? "" : "s"} vs prior day`
    : `lost ${amount} place${amount === 1 ? "" : "s"} vs prior day`;
  if (metric === "starIncomeGap") return delta < 0
    ? `gap narrowed by ${money(amount)} (gained ground)`
    : `gap widened by ${money(amount)} (lost ground)`;
  if (metric === "stockQuantity") return delta > 0
    ? `gained ${quantity(amount)} units vs prior day`
    : `lost ${quantity(amount)} units vs prior day`;
  return delta > 0
    ? `gained ${money(amount)} vs prior day`
    : `lost ${money(amount)} vs prior day`;
}

function metricLine(label, metric, current, previous) {
  const formatted = metric === "starLevel"
    ? (isFiniteNumber(current) ? `${current} ★` : "Not available")
    : metric === "companyRank"
      ? (isFiniteNumber(current) ? `#${current}` : "Not available")
      : metric === "stockQuantity"
        ? quantity(current)
        : money(current);
  return `• ${label}: ${formatted} | ${movement(metric, current, previous)}`;
}

export function buildDailySummaryMessage({ reportingDay, companies }) {
  const blocks = [`📊 DAILY COMPANY SUMMARY · ${reportingDay}`, "Changes are versus the previous Torn reporting day."];
  const source = Array.isArray(companies) ? companies : [];
  if (!source.length) blocks.push("", "No connected company data was available for this report.");
  let omitted = 0;
  for (const company of source) {
    const name = String(company.name || "Company").replace(/@/g, "@\u200b").replace(/[\r\n]+/g, " ").slice(0, 90);
    const current = company.metrics || {};
    const previous = company.previousMetrics || {};
    const starGapLine = isFiniteNumber(current.starLevel) && current.starLevel >= 10
      ? `• Income gap to next star: N/A (maximum star level) | ${
          isFiniteNumber(previous.starLevel)
            ? previous.starLevel >= 10
              ? (previous.starLevel === current.starLevel ? "no change vs prior day" : "maximum star level maintained")
              : "reached maximum star level vs prior day"
            : "not applicable at maximum star level"
        }`
      : metricLine("Income gap to next star", "starIncomeGap", current.starIncomeGap, previous.starIncomeGap);
    const lines = [
      `**${name}**`,
      metricLine("Daily income", "dailyIncome", current.dailyIncome, previous.dailyIncome),
      metricLine("Daily profit", "dailyProfit", current.dailyProfit, previous.dailyProfit),
      ...(current.dailyProfitSource === "calculated" ? [
        "  ↳ Source: calculated from saved advertising, wages, and stock-order expenses",
        ...(isFiniteNumber(current.profitReconciliationDelta) && isFiniteNumber(current.reportedDailyProfit)
          ? ["  ↳ Torn-reported profit: " + money(current.reportedDailyProfit) + " (difference: " + money(current.profitReconciliationDelta) + ")"]
          : [])
      ] : current.dailyProfitSource === "reconstructed"
        ? ["  ↳ Source: reconstructed from saved daily expenses"]
        : []),
      metricLine("Star level", "starLevel", current.starLevel, previous.starLevel),
      starGapLine,
      metricLine("Company rank", "companyRank", current.companyRank, previous.companyRank),
      metricLine("Stock quantity", "stockQuantity", current.stockQuantity, previous.stockQuantity),
    ];
    if (company.snapshotDay !== reportingDay) lines.push(company.snapshotDay ? `⚠️ Latest saved company snapshot: ${company.snapshotDay}; today's snapshot is missing.` : "⚠️ No saved company snapshot is available; today's snapshot is missing.");
    if (!company.previousDayAvailable) lines.push("Prior-day comparison unavailable where no previous-day value was saved.");
    const candidate = "\n\n" + lines.join("\n");
    if (blocks.join("\n").length + candidate.length > 1750) { omitted += 1; continue; }
    blocks.push(candidate);
  }
  if (omitted) blocks.push("", `…${omitted} additional company summary block(s) omitted to fit Discord's single-message limit.`);
  return blocks.join("\n").slice(0, 1900);
}

export function summaryMetricValues(point, rankingRows, company, starIncomeBuffers = []) {
  if (!point || typeof point !== "object") return {
    dailyIncome: null, dailyProfit: null, dailyProfitSource: "incomplete", reportedDailyProfit: null, profitReconciliationDelta: null,
    starLevel: null, starIncomeGap: null, companyRank: null, stockQuantity: null, weeklyIncome: null,
  };
  const weeklyIncome = isFiniteNumber(point.weeklyIncome) ? point.weeklyIncome : null;
  const starLevel = isFiniteNumber(point.rating) ? point.rating : null;
  const ranking = calculateRankingMetrics({
    companyId: company.companyId,
    companyType: company.companyType,
    companyTypeId: company.companyTypeId,
    weeklyIncome,
    starLevel,
  }, rankingRows, starIncomeBuffers);
  // The company-history endpoint already reconstructs profit from saved
  // daily income, advertising, wages, and stock-order expense when all inputs
  // are complete. Keep that calculated value as the primary figure while
  // preserving Torn's reported value separately for reconciliation.
  const sourceDailyProfit = isFiniteNumber(point.dailyProfit) ? point.dailyProfit : null
  const calculatedDailyProfit = isFiniteNumber(point.calculatedDailyProfit) ? point.calculatedDailyProfit : null
  const reportedDailyProfit = point.dailyProfitSource === "reported" ? sourceDailyProfit : null
  const dailyProfit = calculatedDailyProfit ?? sourceDailyProfit
  const dailyProfitSource = calculatedDailyProfit !== null
    ? "calculated"
    : point.dailyProfitSource === "reconstructed" ? "reconstructed"
      : sourceDailyProfit !== null ? "reported" : "incomplete"
  return {
    dailyIncome: isFiniteNumber(point.dailyIncome) ? point.dailyIncome : null,
    dailyProfit,
    dailyProfitSource,
    reportedDailyProfit,
    profitReconciliationDelta: isFiniteNumber(point.profitReconciliationDelta) ? point.profitReconciliationDelta : null,
    starLevel,
    starIncomeGap: ranking.starIncomeGap,
    companyRank: ranking.companyRank,
    stockQuantity: isFiniteNumber(point.stockQuantity) ? point.stockQuantity : null,
    weeklyIncome,
  };
}

/**
 * Evaluate an account's quiet-hours window at a supplied instant.
 * The optional clock keeps timezone and daylight-saving behavior deterministic in tests.
 */
export function isDuringQuietHours(preferences, now = new Date()) {
  if (!(preferences?.quietHoursEnabled === true || Number(preferences?.quietHoursEnabled) === 1)) return false;
  const timezone = typeof preferences.timezone === "string" && preferences.timezone ? preferences.timezone : "UTC";
  const startText = typeof preferences.quietHoursStart === "string" ? preferences.quietHoursStart : "22:00";
  const endText = typeof preferences.quietHoursEnd === "string" ? preferences.quietHoursEnd : "08:00";
  const minutes = value => {
    const match = String(value).match(/^(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hour = Number(match[1]), minute = Number(match[2]);
    return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
  };
  const start = minutes(startText), end = minutes(endText);
  if (start === null || end === null || start === end) return false;
  try {
    const instant = now instanceof Date ? now : new Date(now);
    if (!Number.isFinite(instant.getTime())) return false;
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(instant).split(":");
    const current = Number(parts[0]) * 60 + Number(parts[1]);
    return start < end ? current >= start && current < end : current >= start || current < end;
  } catch {
    return false;
  }
}
