/**
 * Per-habit stats shown on the cards: streaks and completion rate. The overall
 * habit score lives in `score.ts`.
 */
import {
  HABIT_STATUS_COMPLETED,
  HABIT_STATUS_MISSED,
  HABIT_STATUS_SKIPPED,
  isDailyHabit
} from './constant'
import { formatDate, parseLocalDay, startOfWeek, weekKey } from './date'
import { HabitLog } from '@/interfaces/habitLog'
import { GRACE_DAYS } from './score'

const STREAK_LOOKBACK_DAYS = 365
const STREAK_LOOKBACK_WEEKS = 104
const DAYS_PER_WEEK = 7

/**
 * Completed logs per week, keyed by the `formatDate` of the week's first day
 * (per `firstDayOfWeek`). Only `HABIT_STATUS_COMPLETED` counts toward a weekly
 * goal; skipped days are intentional pauses and do not advance the target.
 */
const weeklyCompletionCounts = (
  records: HabitLog[],
  firstDayOfWeek: number
): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const r of records) {
    if (r.state !== HABIT_STATUS_COMPLETED) continue
    const key = weekKey(parseLocalDay(r.date), firstDayOfWeek)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * Current streak, in weeks, for a habit with a weekly goal: consecutive weeks
 * (ending with the current one) in which at least `target` days were completed.
 * The in-progress week counts only once its target is already met; before that
 * it neither adds to nor breaks the streak.
 */
const calculateWeeklyStreak = (
  records: HabitLog[],
  target: number,
  firstDayOfWeek: number
): number => {
  const counts = weeklyCompletionCounts(records, firstDayOfWeek)
  const cursor = startOfWeek(new Date(), firstDayOfWeek)

  let streak = 0
  for (let i = 0; i < STREAK_LOOKBACK_WEEKS; i++) {
    const done = counts.get(formatDate(cursor)) ?? 0
    if (done >= target) {
      streak++
    } else if (i === 0) {
      // current week still in progress - don't count it yet, keep looking back
    } else {
      break
    }
    cursor.setDate(cursor.getDate() - DAYS_PER_WEEK)
  }

  return streak
}

/** Longest run of consecutive weeks that met `target`, anywhere in the history. */
const getLongestWeeklyStreak = (
  records: HabitLog[],
  target: number,
  firstDayOfWeek: number
): number => {
  const counts = weeklyCompletionCounts(records, firstDayOfWeek)
  if (counts.size === 0) return 0

  const earliest = records
    .map((r) => r.date)
    .reduce((min, d) => (d < min ? d : min), records[0].date)
  const thisWeekStart = startOfWeek(new Date(), firstDayOfWeek)
  const cursor = startOfWeek(parseLocalDay(earliest), firstDayOfWeek)

  let maxStreak = 0
  let run = 0
  while (cursor <= thisWeekStart) {
    const done = counts.get(formatDate(cursor)) ?? 0
    const isCurrentWeek = cursor.getTime() === thisWeekStart.getTime()
    if (done >= target) {
      run++
      maxStreak = Math.max(maxStreak, run)
    } else if (!isCurrentWeek) {
      run = 0
    }
    cursor.setDate(cursor.getDate() + DAYS_PER_WEEK)
  }

  return maxStreak
}

/**
 * Percentage of *tracked* days (completed or missed) that were completed.
 * Skipped days are intentional pauses and are excluded from the denominator.
 */
export const calculateCompletionRate = (records: HabitLog[]): number => {
  const tracked = records.filter(
    (r) => r.state === HABIT_STATUS_COMPLETED || r.state === HABIT_STATUS_MISSED
  )
  if (tracked.length === 0) return 0

  const completedCount = tracked.filter((r) => r.state === HABIT_STATUS_COMPLETED).length
  return Math.round((completedCount / tracked.length) * 100)
}

/**
 * Current streak. For a daily habit (`targetPerWeek` 7) this is consecutive
 * completed days ending today: a skipped day keeps it alive without extending
 * it, a missed day ends it, and an unlogged day is neutral while it is inside
 * the score's grace period and ends the streak once that has passed. For a habit
 * with a weekly goal it is counted in *weeks* that met the target - see
 * `calculateWeeklyStreak`.
 */
export const calculateStreak = (
  records: HabitLog[],
  targetPerWeek = DAYS_PER_WEEK,
  firstDayOfWeek = 0
): number => {
  if (!isDailyHabit(targetPerWeek)) {
    return calculateWeeklyStreak(records, targetPerWeek, firstDayOfWeek)
  }

  const byDate = new Map(records.map((r) => [r.date, r]))
  const cursor = new Date()

  let streak = 0
  for (let i = 0; i <= STREAK_LOOKBACK_DAYS; i++) {
    const state = byDate.get(formatDate(cursor))?.state ?? 0

    if (state === HABIT_STATUS_COMPLETED) {
      streak++
    } else if (state === HABIT_STATUS_SKIPPED) {
      // neutral: neither extends nor breaks the streak
    } else if (state === HABIT_STATUS_MISSED) {
      break
    } else if (i <= GRACE_DAYS) {
      // not logged yet, and still backfillable - the score treats these days as
      // neutral too, so the badge and the ledger agree
    } else {
      break
    }

    cursor.setDate(cursor.getDate() - 1)
  }

  return streak
}

/**
 * Longest streak ever: consecutive completed days for a daily habit, or
 * consecutive weeks that met the target for a habit with a weekly goal.
 */
export const getLongestStreak = (
  records: HabitLog[],
  targetPerWeek = DAYS_PER_WEEK,
  firstDayOfWeek = 0
): number => {
  if (!isDailyHabit(targetPerWeek)) {
    return getLongestWeeklyStreak(records, targetPerWeek, firstDayOfWeek)
  }

  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date))

  let maxStreak = 0
  let currentStreak = 0

  for (const record of sorted) {
    if (record.state === HABIT_STATUS_COMPLETED) {
      currentStreak++
      maxStreak = Math.max(maxStreak, currentStreak)
    } else if (record.state === HABIT_STATUS_MISSED) {
      currentStreak = 0
    }
    // skipped: leave the run untouched
  }

  return maxStreak
}
