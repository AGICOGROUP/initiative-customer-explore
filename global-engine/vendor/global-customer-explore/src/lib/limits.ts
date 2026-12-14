export const PRESET_LIMITS = [50, 100, 200] as const

export const MIN_RUN_LIMIT = 1
export const MAX_RUN_LIMIT = 1000

export function clampRunLimit(value: unknown, fallback = PRESET_LIMITS[0]): number {
  const raw = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN
  if (!Number.isFinite(raw)) return fallback
  return Math.min(MAX_RUN_LIMIT, Math.max(MIN_RUN_LIMIT, Math.round(raw)))
}
