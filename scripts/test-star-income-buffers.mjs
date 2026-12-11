import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

// Compile the focused TypeScript module with the project's installed compiler;
// CI intentionally runs Node 20, which does not provide native type stripping.
const require = createRequire(import.meta.url)
const ts = require("typescript")
const source = readFileSync(new URL("../src/lib/company/star-income-buffers.ts", import.meta.url), "utf8")
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
const compiledPath = path.join(tmpdir(), `nfp-star-income-buffers-${process.pid}.cjs`)
writeFileSync(compiledPath, compiled.outputText)
const { buildRankedGlobalStarIncomeBuffers, resolveStarIncomeProgress } = require(compiledPath)
unlinkSync(compiledPath)

const rows = []
for (let index = 0; index < 75; index += 1) {
  rows.push({ companyTypeId: 1, companyType: "Oil Rig", starRating: 10, weeklyIncome: 2000 - index })
}
// Company B is currently 9 stars but ranks #76; Company A is currently 10 stars but ranks #77.
const companyA = { companyTypeId: 1, companyType: "Oil Rig", starRating: 10, weeklyIncome: 1924 }
const companyB = { companyTypeId: 1, companyType: "Oil Rig", starRating: 9, weeklyIncome: 1925 }
rows.push(companyA, companyB, { companyTypeId: 1, companyType: "Oil Rig", starRating: 9, weeklyIncome: 1923 })
rows.push(
  { companyTypeId: 2, companyType: "Grocery Store", starRating: 10, weeklyIncome: 500 },
  { companyTypeId: 2, companyType: "Grocery Store", starRating: 9, weeklyIncome: 400 },
)

const buffers = buildRankedGlobalStarIncomeBuffers(rows)
const oilTen = buffers.find((row) => row.companyTypeId === 1 && row.starRating === 10)
const oilNine = buffers.find((row) => row.companyTypeId === 1 && row.starRating === 9)
assert.equal(oilTen?.companyCount, 76)
assert.equal(oilTen?.minWeeklyIncome, 1925)
assert.equal(oilTen?.maxWeeklyIncome, 2000)
assert.equal(oilNine?.companyCount, 2)
assert.equal(oilNine?.maxWeeklyIncome, 1924)

const companyBProgress = resolveStarIncomeProgress(buffers, 1, "Oil Rig", companyB.starRating, companyB.weeklyIncome)
assert.equal(companyBProgress.currentStarRating, 9)
assert.equal(companyBProgress.currentStarIncome, 1923)
assert.equal(companyBProgress.currentStarGap, 0)
assert.equal(companyBProgress.nextStarRating, 10)
assert.equal(companyBProgress.nextStarIncome, 1925)
assert.equal(companyBProgress.nextStarGap, 0)

const companyAProgress = resolveStarIncomeProgress(buffers, 1, "Oil Rig", companyA.starRating, companyA.weeklyIncome)
assert.equal(companyAProgress.currentStarRating, 10)
assert.equal(companyAProgress.currentStarIncome, 1925)
assert.equal(companyAProgress.currentStarGap, 1, "The dashboard must show the additional weekly income needed to stay in the current star band.")
assert.equal(companyAProgress.previousStarRating, 9)
assert.equal(companyAProgress.previousStarIncome, 1924)
assert.equal(companyAProgress.previousStarGap, 0)

assert.throws(() => buildRankedGlobalStarIncomeBuffers([
  { companyTypeId: 1, companyType: "Oil Rig", starRating: 10, weeklyIncome: null },
]), /weekly income for every CSV company/)
console.log("Rank-based global star-income buffer regression tests passed.")
