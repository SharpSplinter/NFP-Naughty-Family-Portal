/**
 * Torn publishes the company CSV shortly after UTC midnight every day, including
 * weekends. Each 00:10 UTC capture belongs to the UTC/TCT company day that just
 * ended (the prior UTC date).
 */
export function companySnapshotReportingDay(scheduledAt: string | number | Date): string {
  const scheduled = new Date(scheduledAt)
  if (!Number.isFinite(scheduled.getTime())) throw new Error("Daily company snapshot schedule timestamp is invalid.")
  scheduled.setUTCDate(scheduled.getUTCDate() - 1)
  return scheduled.toISOString().slice(0, 10)
}

export type CompanySnapshotRow = {
  companyId: string
  companyName: string
  companyTypeId: number
  companyType: string
  starRating: number | null
  dailyIncome: number | null
  weeklyIncome: number | null
}

export type TrackedCompanyRank = CompanySnapshotRow & {
  globalRank: number
  typeRank: number
  companyTypeCount: number
  averageDailyIncome: number | null
}

function parseCsvRecords(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "")
  const records: string[][] = []
  let record: string[] = []
  let field = ""
  let quoted = false
  let closedQuote = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1 }
        else { quoted = false; closedQuote = true }
      } else field += character
      continue
    }
    if (character === '"') {
      if (field.length !== 0 || closedQuote) throw new Error("Torn company snapshot CSV contains a quote in an unquoted field.")
      quoted = true
      continue
    }
    if (character === ",") { record.push(field); field = ""; closedQuote = false; continue }
    if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1
      record.push(field)
      if (record.some((value) => value.trim() !== "")) records.push(record)
      record = []; field = ""; closedQuote = false
      continue
    }
    if (closedQuote && character.trim() !== "") throw new Error("Torn company snapshot CSV contains characters after a closing quote.")
    if (!closedQuote) field += character
  }
  if (quoted) throw new Error("Torn company snapshot CSV ended inside a quoted field.")
  if (field.length > 0 || record.length > 0) {
    record.push(field)
    if (record.some((value) => value.trim() !== "")) records.push(record)
  }
  return records
}

function numericCsvValue(value: string | undefined): number | null {
  const normalized = value?.trim() ?? ""
  if (!normalized) return null
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function positiveCsvInteger(value: string | undefined, field: string, rowNumber: number): number {
  const parsed = numericCsvValue(value)
  if (parsed === null || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error("Torn company snapshot CSV contains an invalid " + field + " at data row " + rowNumber + ".")
  }
  return parsed
}

/** Parse Torn's daily /company/snapshot CSV, including standard CSV quoting and embedded newlines. */
export function parseCompanySnapshotCsv(
  csv: string,
  typeNames: ReadonlyMap<number, string> = new Map<number, string>(),
): CompanySnapshotRow[] {
  if (typeof csv !== "string" || !csv.trim()) throw new Error("Torn returned an empty company snapshot CSV.")
  const records = parseCsvRecords(csv)
  if (records.length < 2) throw new Error("Torn company snapshot CSV did not contain any company rows.")
  const headers = records[0].map((value) => value.trim().toLocaleLowerCase())
  const headerIndex = new Map<string, number>()
  headers.forEach((header, index) => {
    if (!header) throw new Error("Torn company snapshot CSV contains an empty column name.")
    if (headerIndex.has(header)) throw new Error("Torn company snapshot CSV contains a duplicate column: " + header + ".")
    headerIndex.set(header, index)
  })
  for (const required of ["id", "name", "type", "rating", "daily_income", "weekly_income"]) {
    if (!headerIndex.has(required)) throw new Error("Torn company snapshot CSV is missing the required " + required + " column.")
  }
  const rows: CompanySnapshotRow[] = []
  const seenIds = new Set<string>()
  for (let index = 1; index < records.length; index += 1) {
    const values = records[index]
    if (values.length !== headers.length) throw new Error("Torn company snapshot CSV has an inconsistent column count at data row " + index + ".")
    const value = (name: string) => values[headerIndex.get(name)!]
    const companyId = String(positiveCsvInteger(value("id"), "company ID", index))
    if (seenIds.has(companyId)) throw new Error("Torn company snapshot CSV contains duplicate company ID " + companyId + ".")
    seenIds.add(companyId)
    const companyTypeId = positiveCsvInteger(value("type"), "company type ID", index)
    const starRating = numericCsvValue(value("rating"))
    rows.push({
      companyId,
      companyName: value("name").trim() || "Company #" + companyId,
      companyTypeId,
      companyType: typeNames.get(companyTypeId)?.trim() || "Type #" + companyTypeId,
      starRating: starRating !== null && starRating >= 0 ? starRating : null,
      dailyIncome: numericCsvValue(value("daily_income")),
      weeklyIncome: numericCsvValue(value("weekly_income")),
    })
  }
  if (!rows.length) throw new Error("Torn company snapshot CSV did not contain any valid companies.")
  return rows
}

/**
 * Reject a syntactically valid snapshot that suddenly contains far fewer
 * companies than the prior complete capture. A first capture has no baseline.
 */
export function assertCompanySnapshotCompleteness(
  currentCount: number,
  previousCount: number | null,
  minimumRetainedRatio = 0.8,
): void {
  if (!Number.isSafeInteger(currentCount) || currentCount <= 0) {
    throw new Error("Torn company snapshot did not contain a positive, safe company count.")
  }
  if (previousCount === null) return
  if (!Number.isSafeInteger(previousCount) || previousCount <= 0) {
    throw new Error("The previous global company snapshot count is invalid.")
  }
  if (!Number.isFinite(minimumRetainedRatio) || minimumRetainedRatio <= 0 || minimumRetainedRatio > 1) {
    throw new Error("The minimum global company snapshot completeness ratio is invalid.")
  }
  const minimumExpectedCount = Math.floor(previousCount * minimumRetainedRatio)
  if (currentCount < minimumExpectedCount) {
    throw new Error(
      "Torn company snapshot is incomplete: received " + currentCount +
      " companies; at least " + minimumExpectedCount + " were expected from the previous complete snapshot.",
    )
  }
}

/**
 * Rank in memory across all companies, then return only portal-tracked IDs.
 * All star levels contribute to the type denominator. Equal incomes share
 * competition rank (1, 1, 3); missing weekly income is not treated as zero.
 */
export function rankTrackedCompanySnapshotRows(
  rows: readonly CompanySnapshotRow[],
  trackedCompanyIds: ReadonlySet<string>,
): TrackedCompanyRank[] {
  if (!rows.length) return []
  const typeGroups = new Map<number, CompanySnapshotRow[]>()
  const typeCounts = new Map<number, number>()
  for (const row of rows) {
    typeCounts.set(row.companyTypeId, (typeCounts.get(row.companyTypeId) ?? 0) + 1)
    const group = typeGroups.get(row.companyTypeId) ?? []
    group.push(row)
    typeGroups.set(row.companyTypeId, group)
  }
  const globalRanks = new Map<string, number>()
  const global = rows.filter((row) => row.weeklyIncome !== null).slice()
    .sort((a, b) => Number(b.weeklyIncome) - Number(a.weeklyIncome))
  let previous: number | null = null
  let rank = 0
  global.forEach((row, index) => {
    const income = Number(row.weeklyIncome)
    if (previous === null || income !== previous) rank = index + 1
    globalRanks.set(row.companyId, rank)
    previous = income
  })
  const typeRanks = new Map<string, number>()
  for (const group of typeGroups.values()) {
    const sorted = group.filter((row) => row.weeklyIncome !== null).slice()
      .sort((a, b) => Number(b.weeklyIncome) - Number(a.weeklyIncome))
    let priorIncome: number | null = null
    let typeRank = 0
    sorted.forEach((row, index) => {
      const income = Number(row.weeklyIncome)
      if (priorIncome === null || income !== priorIncome) typeRank = index + 1
      typeRanks.set(row.companyId, typeRank)
      priorIncome = income
    })
  }
  return rows.flatMap((row) => {
    if (!trackedCompanyIds.has(row.companyId) || row.weeklyIncome === null) return []
    const globalRank = globalRanks.get(row.companyId)
    const typeRank = typeRanks.get(row.companyId)
    const companyTypeCount = typeCounts.get(row.companyTypeId)
    if (!globalRank || !typeRank || !companyTypeCount) return []
    return [{ ...row, globalRank, typeRank, companyTypeCount, averageDailyIncome: row.weeklyIncome / 7 }]
  })
}
