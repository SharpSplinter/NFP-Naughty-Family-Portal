export type GlobalStarIncomeBufferInput = { companyTypeId: number; companyType: string; starRating: number | null; weeklyIncome: number | null }
export type GlobalStarIncomeBuffer = {
  companyTypeId: number
  companyType: string
  starRating: number
  minWeeklyIncome: number
  maxWeeklyIncome: number
  thirdLowestWeeklyIncome: number | null
  companyCount: number
}
export type GlobalStarIncomeBufferPage = GlobalStarIncomeBuffer & { lowestWeeklyIncomes: number[] }
export type StarIncomeProgress = {
  nextStarRating: number | null
  nextStarIncome: number | null
  nextStarGap: number | null
  nextStarCompanyCount: number | null
  previousStarRating: number | null
  previousStarIncome: number | null
  previousStarGap: number | null
  previousStarCompanyCount: number | null
}

function updateLowestThree(values: readonly number[], income: number): number[] {
  return [...values, income].sort((a, b) => a - b).slice(0, 3)
}

function thirdLowest(values: readonly number[]): number | null {
  return values.length >= 3 ? values[2] : null
}

/**
 * Build page-local aggregates for weekly global star-income benchmarks.
 * Zero-income companies remain eligible at 0 stars, but are excluded at
 * every higher star level. Keep the three lowest values so page aggregates
 * can be merged without losing the true third-lowest value across pages.
 */
export function buildGlobalStarIncomeBuffers(rows: readonly GlobalStarIncomeBufferInput[]): GlobalStarIncomeBufferPage[] {
  const byType = new Map<number, { companyType: string; companies: GlobalStarIncomeBufferInput[]; countsByStar: Map<number, number> }>()
  for (const row of rows) {
    if (!Number.isFinite(row.companyTypeId) || row.companyTypeId <= 0 || row.starRating === null ||
      !Number.isInteger(row.starRating) || row.starRating < 0 || row.starRating > 10 || row.weeklyIncome === null ||
      !Number.isFinite(row.weeklyIncome)) {
      throw new Error("The global star-income calculation requires a valid company type, 0-10 star rating, and weekly income for every CSV company.")
    }
    const current = byType.get(row.companyTypeId) ?? {
      companyType: row.companyType.trim() || "Unknown",
      companies: [],
      countsByStar: new Map<number, number>(),
    }
    current.companies.push(row)
    current.countsByStar.set(row.starRating, (current.countsByStar.get(row.starRating) ?? 0) + 1)
    byType.set(row.companyTypeId, current)
  }

  const result: GlobalStarIncomeBufferPage[] = []
  for (const [companyTypeId, group] of byType) {
    // Current star ratings define the number of slots at each level, never the
    // income ordering. Every company competes in one descending type-wide list.
    const ordered = group.companies.slice().sort((a, b) => Number(b.weeklyIncome) - Number(a.weeklyIncome))
    let offset = 0
    for (const starRating of Array.from(group.countsByStar.keys()).sort((a, b) => b - a)) {
      const companyCount = group.countsByStar.get(starRating) ?? 0
      const band = ordered.slice(offset, offset + companyCount)
      if (band.length !== companyCount) throw new Error("The global company-type income ranking did not fill every star-level position.")
      const incomes = band.map((company) => Number(company.weeklyIncome))
      const lowestWeeklyIncomes = incomes.slice().sort((a, b) => a - b).slice(0, 3)
      result.push({
        companyTypeId,
        companyType: group.companyType,
        starRating,
        minWeeklyIncome: incomes[incomes.length - 1],
        maxWeeklyIncome: incomes[0],
        thirdLowestWeeklyIncome: thirdLowest(lowestWeeklyIncomes),
        companyCount,
        lowestWeeklyIncomes,
      })
      offset += companyCount
    }
    if (offset !== ordered.length) throw new Error("The global company-type star-level counts did not cover every ranked company.")
  }
  return result.sort((a, b) => a.companyTypeId - b.companyTypeId || b.starRating - a.starRating)
}

/**
 * Build the daily rank-based star bands from the complete Company/Snapshot CSV.
 * The observed star population defines each band's capacity; weekly income
 * across every star level defines which companies occupy those positions.
 * This function must receive the complete snapshot, never an individual page.
 */
export function buildRankedGlobalStarIncomeBuffers(rows: readonly GlobalStarIncomeBufferInput[]): GlobalStarIncomeBufferPage[] {
  const byType = new Map<number, { companyType: string; companies: GlobalStarIncomeBufferInput[]; countsByStar: Map<number, number> }>()
  for (const row of rows) {
    if (!Number.isSafeInteger(row.companyTypeId) || row.companyTypeId <= 0 || row.starRating === null ||
      !Number.isInteger(row.starRating) || row.starRating < 0 || row.starRating > 10 || row.weeklyIncome === null ||
      !Number.isFinite(row.weeklyIncome)) {
      throw new Error("The daily star-band calculation requires a valid company type, 0-10 star rating, and weekly income for every CSV company.")
    }
    const group = byType.get(row.companyTypeId) ?? {
      companyType: row.companyType.trim() || "Unknown",
      companies: [],
      countsByStar: new Map<number, number>(),
    }
    group.companies.push(row)
    group.countsByStar.set(row.starRating, (group.countsByStar.get(row.starRating) ?? 0) + 1)
    byType.set(row.companyTypeId, group)
  }

  const result: GlobalStarIncomeBufferPage[] = []
  for (const [companyTypeId, group] of byType) {
    // Current stars determine slot counts only. All companies compete together.
    const ordered = group.companies.slice().sort((a, b) => Number(b.weeklyIncome) - Number(a.weeklyIncome))
    let offset = 0
    for (const starRating of Array.from(group.countsByStar.keys()).sort((a, b) => b - a)) {
      const companyCount = group.countsByStar.get(starRating) ?? 0
      const band = ordered.slice(offset, offset + companyCount)
      if (band.length !== companyCount) throw new Error("The global company-type income ranking did not fill every star-level position.")
      const incomes = band.map((company) => Number(company.weeklyIncome))
      const lowestWeeklyIncomes = incomes.slice().sort((a, b) => a - b).slice(0, 3)
      result.push({
        companyTypeId,
        companyType: group.companyType,
        starRating,
        minWeeklyIncome: incomes[incomes.length - 1],
        maxWeeklyIncome: incomes[0],
        thirdLowestWeeklyIncome: thirdLowest(lowestWeeklyIncomes),
        companyCount,
        lowestWeeklyIncomes,
      })
      offset += companyCount
    }
    if (offset !== ordered.length) throw new Error("The global company-type star-level counts did not cover every ranked company.")
  }
  return result.sort((a, b) => a.companyTypeId - b.companyTypeId || b.starRating - a.starRating)
}

/** Merge page-local aggregates while retaining the globally lowest three eligible incomes. */
export function mergeGlobalStarIncomeBuffers(groups: readonly (readonly GlobalStarIncomeBufferPage[])[]): GlobalStarIncomeBufferPage[] {
  const merged = new Map<string, GlobalStarIncomeBufferPage>()
  for (const group of groups) for (const row of group) {
    const lowest = row.lowestWeeklyIncomes
    if (!Number.isFinite(row.companyTypeId) || row.companyTypeId <= 0 || !Number.isFinite(row.starRating) ||
      !Number.isFinite(row.minWeeklyIncome) || !Number.isFinite(row.maxWeeklyIncome) ||
      !Number.isInteger(row.companyCount) || row.companyCount <= 0 || row.minWeeklyIncome > row.maxWeeklyIncome ||
      !Array.isArray(lowest) || lowest.length !== Math.min(3, row.companyCount) ||
      lowest.some((value, index) => !Number.isFinite(value) || (index > 0 && value < lowest[index - 1])) ||
      row.thirdLowestWeeklyIncome !== thirdLowest(lowest)) continue

    const key = row.companyTypeId + ":" + row.starRating
    const current = merged.get(key)
    if (current) {
      current.minWeeklyIncome = Math.min(current.minWeeklyIncome, row.minWeeklyIncome)
      current.maxWeeklyIncome = Math.max(current.maxWeeklyIncome, row.maxWeeklyIncome)
      current.companyCount += row.companyCount
      current.lowestWeeklyIncomes = [...current.lowestWeeklyIncomes, ...lowest].sort((a, b) => a - b).slice(0, 3)
      current.thirdLowestWeeklyIncome = thirdLowest(current.lowestWeeklyIncomes)
    } else {
      merged.set(key, { ...row, lowestWeeklyIncomes: [...lowest] })
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.companyTypeId - b.companyTypeId || a.starRating - b.starRating)
}

export function resolveStarIncomeProgress(buffers: readonly GlobalStarIncomeBuffer[], companyTypeId: number | string | null | undefined, companyType: string | null | undefined, starRating: number | null | undefined, weeklyIncome: number | null | undefined): StarIncomeProgress {
  const id = companyTypeId == null ? null : Number(companyTypeId)
  const name = (companyType ?? "").trim().toLocaleLowerCase()
  const matching = buffers.filter(row => id !== null && Number.isFinite(id) && id > 0
    ? row.companyTypeId === id
    : name !== "" && row.companyType.trim().toLocaleLowerCase() === name)
  if (starRating == null || !Number.isFinite(starRating)) return {
    nextStarRating: null, nextStarIncome: null, nextStarGap: null, nextStarCompanyCount: null,
    previousStarRating: null, previousStarIncome: null, previousStarGap: null, previousStarCompanyCount: null,
  }
  const next = matching.filter(row => row.starRating > starRating).sort((a, b) => a.starRating - b.starRating)[0] ?? null
  const previous = matching.filter(row => row.starRating < starRating).sort((a, b) => b.starRating - a.starRating)[0] ?? null
  const income = typeof weeklyIncome === "number" && Number.isFinite(weeklyIncome) ? weeklyIncome : null
  // The next-star cutoff is the lowest income in the higher-star rank band.
  // The previous-star ceiling is the highest income in the lower-star band.
  const nextIncome = next?.minWeeklyIncome ?? null
  const previousIncome = previous?.maxWeeklyIncome ?? null
  return {
    nextStarRating: next?.starRating ?? null,
    nextStarIncome: nextIncome,
    nextStarGap: next && income !== null && nextIncome !== null ? Math.max(0, nextIncome - income) : null,
    nextStarCompanyCount: next?.companyCount ?? null,
    previousStarRating: previous?.starRating ?? null,
    previousStarIncome: previousIncome,
    previousStarGap: previous && income !== null && previousIncome !== null ? Math.max(0, income - previousIncome) : null,
    previousStarCompanyCount: previous?.companyCount ?? null,
  }
}
