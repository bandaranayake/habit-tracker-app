// Log-entry states (the `state` column on habit_logs).
export const HABIT_STATUS_MISSED = 1
export const HABIT_STATUS_COMPLETED = 2
export const HABIT_STATUS_SKIPPED = 3

// Habit row lifecycle (the `status` column on habits). Deleted rows (0) never
// reach the renderer.
export const HABIT_ACTIVE = 1
export const HABIT_ARCHIVED = 2

export const HABIT_COLORS = [
  'bg-blue-500',
  'bg-green-500',
  'bg-purple-500',
  'bg-orange-500',
  'bg-pink-500',
  'bg-teal-500',
  'bg-red-500',
  'bg-indigo-500'
]

// --- Score inputs ----------------------------------------------------------

/** Relative importance of a habit: a free numeric input, clamped to this range. */
export const HABIT_WEIGHT_MIN = 0.1
export const HABIT_WEIGHT_MAX = 5
export const HABIT_WEIGHT_STEP = 0.1

/** Round to the weight step and clamp to the allowed range. Invalid input -> 1. */
export const clampWeight = (weight: number): number => {
  if (!Number.isFinite(weight)) return 1
  const stepped = Math.round(weight / HABIT_WEIGHT_STEP) * HABIT_WEIGHT_STEP
  const clamped = Math.min(HABIT_WEIGHT_MAX, Math.max(HABIT_WEIGHT_MIN, stepped))
  // The step is 0.1, so one decimal is exact; this clears float noise.
  return Math.round(clamped * 10) / 10
}

/** A daily habit: the target is every day of the week. */
export const DAILY_TARGET_PER_WEEK = 7

// Selectable per-habit weekly goal, 1-7 required completions per week. `7` is a
// daily habit; below that, off days are not penalised.
export const HABIT_TARGET_OPTIONS: { value: number; label: string }[] = [
  { value: 7, label: 'Daily' },
  { value: 1, label: '1×/week' },
  { value: 2, label: '2×/week' },
  { value: 3, label: '3×/week' },
  { value: 4, label: '4×/week' },
  { value: 5, label: '5×/week' },
  { value: 6, label: '6×/week' }
]

/** Short label for a habit's goal, e.g. `"3×/week"` or `"Daily"`. */
export const formatTarget = (targetPerWeek: number): string =>
  targetPerWeek >= DAILY_TARGET_PER_WEEK ? 'Daily' : `${targetPerWeek}×/week`

/** Whether a habit is expected every day (as opposed to having a weekly goal). */
export const isDailyHabit = (targetPerWeek: number): boolean =>
  targetPerWeek >= DAILY_TARGET_PER_WEEK

// --- App preferences (persisted in the `settings` key/value table) ---------

export type ThemePreference = 'light' | 'dark' | 'system'
export type DateFormatPreference = 'long' | 'iso' | 'us' | 'eu'

/** Keys under which each preference is stored in the `settings` table. */
export const SETTINGS_KEYS = {
  theme: 'theme',
  firstDayOfWeek: 'first_day_of_week',
  dateFormat: 'date_format'
} as const

export const DEFAULT_THEME: ThemePreference = 'system'
/** 0 = Sunday, 1 = Monday - matches `Date#getDay()`. */
export const DEFAULT_FIRST_DAY_OF_WEEK = 0
export const DEFAULT_DATE_FORMAT: DateFormatPreference = 'long'

export const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'Match system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

export const FIRST_DAY_OF_WEEK_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Sunday' },
  { value: 1, label: 'Monday' }
]

export const DATE_FORMAT_OPTIONS: { value: DateFormatPreference; label: string; sample: string }[] =
  [
    { value: 'long', label: 'Long', sample: 'Tuesday, January 6, 2026' },
    { value: 'us', label: 'US (M/D/YYYY)', sample: '1/6/2026' },
    { value: 'eu', label: 'EU (D/M/YYYY)', sample: '6/1/2026' },
    { value: 'iso', label: 'ISO (YYYY-MM-DD)', sample: '2026-01-06' }
  ]
