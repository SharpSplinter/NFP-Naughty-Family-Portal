function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export type TrainingCalibrationProfileRecord = { version: 1; samples: Record<string, Record<string, unknown>[]> }

export function validateTrainingCalibrationProfile(value: unknown): { profile?: TrainingCalibrationProfileRecord; error?: string } {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.samples)) {
    return { error: "Training calibration profile version or structure is invalid." }
  }
  const calibrationStats = ["strength", "defense", "speed", "dexterity"] as const
  const samples: Record<string, Record<string, unknown>[]> = {}
  for (const stat of calibrationStats) {
    const entries = value.samples[stat]
    if (entries === undefined) continue
    if (!Array.isArray(entries)) return { error: "Calibration samples for " + stat + " must be a list." }
    const valid: Record<string, unknown>[] = []
    for (const sample of entries) {
      if (!isRecord(sample)
        || sample.modelVersion !== "gym-gain-v1"
        || sample.stat !== stat
        || typeof sample.logId !== "string" || !sample.logId.trim() || sample.logId.length > 128
        || typeof sample.timestamp !== "number" || !Number.isFinite(sample.timestamp) || sample.timestamp <= 0
        || typeof sample.gymId !== "string" || !sample.gymId.trim() || sample.gymId.length > 80
        || typeof sample.dots !== "number" || !Number.isFinite(sample.dots) || sample.dots <= 0 || sample.dots > 10
        || typeof sample.modifier !== "number" || !Number.isFinite(sample.modifier) || sample.modifier <= 0 || sample.modifier > 100
        || typeof sample.startingHappy !== "number" || !Number.isFinite(sample.startingHappy) || sample.startingHappy < 0 || sample.startingHappy > 99999
        || typeof sample.energyUsed !== "number" || !Number.isFinite(sample.energyUsed) || sample.energyUsed <= 0 || sample.energyUsed > 10000
        || typeof sample.trains !== "number" || !Number.isInteger(sample.trains) || sample.trains < 1 || sample.trains > 1000
        || (sample.happyUsed !== null && (typeof sample.happyUsed !== "number" || !Number.isFinite(sample.happyUsed) || sample.happyUsed < 0 || sample.happyUsed > 99999))
        || typeof sample.actualGain !== "number" || !Number.isFinite(sample.actualGain) || sample.actualGain <= 0
        || typeof sample.expectedGain !== "number" || !Number.isFinite(sample.expectedGain) || sample.expectedGain <= 0
        || typeof sample.correctionFactor !== "number" || !Number.isFinite(sample.correctionFactor) || sample.correctionFactor < 0.9 || sample.correctionFactor > 1.1) {
        return { error: "A " + stat + " calibration sample is invalid or outside the accepted model limits." }
      }
      valid.push({
        modelVersion: "gym-gain-v1", logId: sample.logId.trim(), timestamp: sample.timestamp,
        stat, gymId: sample.gymId.trim(), dots: sample.dots, modifier: sample.modifier,
        startingHappy: sample.startingHappy, energyUsed: sample.energyUsed, trains: sample.trains,
        happyUsed: sample.happyUsed, actualGain: sample.actualGain, expectedGain: sample.expectedGain,
        correctionFactor: sample.correctionFactor,
      })
    }
    const byLogId = new Map(valid.map((sample) => [String(sample.logId), sample]))
    samples[stat] = Array.from(byLogId.values()).sort((left, right) => Number(left.timestamp) - Number(right.timestamp)).slice(-8)
  }
  return { profile: { version: 1, samples } }
}

