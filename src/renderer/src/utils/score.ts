/**
 * The habit score.
 *
 * Two numbers come out of one pass over the logs:
 *
 * - **Ledger** - unbounded lifetime points. Completed days earn; broken streaks
 *   cost. This is the "how much have I built" number.
 * - **Form** - a bounded 0-100 reading of the trailing 30 days: the share of the
 *   points that were available in that window which were actually earned. This is
 *   the "how am I doing right now" number, and it decays if tracking stops.
 *
 * Both are replayed from the logs on every load, so they are a pure function of
 * `(habits, logs, weights, today)`. See README.md for the formulas.
 */
import {
  DAILY_TARGET_PER_WEEK,
  HABIT_STATUS_COMPLETED,
  HABIT_STATUS_MISSED,
  HABIT_STATUS_SKIPPED,
  isDailyHabit
} from './constant'
import { daysBetween, formatDate, parseLocalDay, startOfDay, startOfWeek } from './date'
import { Habit } from '@/interfaces/habit'
import { HabitLog } from '@/interfaces/habitLog'
import { HabitWeight } from '@/interfaces/habitWeight'
import { ChartData } from '@/types/chartData'

/**
 * `B`: points a completed day earns at weight 1, on the days that earn. A habit
 * earns on at most `target_per_week` days per week.
 */
export const GAIN_PER_COMPLETED_DAY = 0.5
/** The streak-independent part of a miss, in completed-days-worth of points. */
export const MISS_BASELINE_DAYS = 1
/** `α`: the share of a streak's accumulated points forfeited when it breaks. */
export const EQUITY_FORFEIT_SHARE = 0.5
/** Equity cap, in completed days: past this, breaking a longer streak costs no more. */
export const EQUITY_CAP_DAYS = 30
/** An unlogged day stays neutral for this many days before it counts as missed. */
export const GRACE_DAYS = 2
/** Length of the trailing window that Form is measured over. */
export const FORM_WINDOW_DAYS = 30

const DAYS_PER_WEEK = 7

/**
 * What a day is worth to the score, after resolving unlogged days.
 * `open` is an unlogged day still inside the grace period, `future` is a day
 * later than today (only reachable while looking ahead inside the current week).
 */
type DayState = 'untracked' | 'completed' | 'skipped' | 'missed' | 'open' | 'future'

/** A day that could still become a completion, for the weekly elimination test. */
const isPotential = (state: DayState): boolean =>
  state === 'completed' || state === 'open' || state === 'future'

/**
 * Cost of a failed period: one completed day's worth of points, plus a share of
 * the equity the broken streak had accumulated, capped so the risk of a long
 * streak stops growing.
 *
 * The baseline does not scale with the target. It does not need to: because a
 * habit only earns on as many days a week as its target, a low target already
 * has proportionally less at stake and fewer failure events, so risk and reward
 * move together without any normalisation.
 */
const failurePenalty = (weight: number, equity: number): number => {
  const baseline = GAIN_PER_COMPLETED_DAY * weight * MISS_BASELINE_DAYS
  const cap = GAIN_PER_COMPLETED_DAY * weight * EQUITY_CAP_DAYS
  return baseline + EQUITY_FORFEIT_SHARE * Math.min(equity, cap)
}

/** Per-habit lookups and bounds, resolved once before the day-by-day pass. */
interface HabitPlan {
  habit: Habit
  target: number
  daily: boolean
  /** Index of the habit's first log: the day it enters the score. */
  firstIdx: number
  /** Last index the habit is tracked on (its archive day), or `Infinity`. */
  lastIdx: number
  /** Weight timeline, ascending; empty falls back to `habit.weight`. */
  steps: HabitWeight[]
  stateAt: (index: number) => DayState
  /** For weekly goals: the index each week was met / lost on. */
  satisfiedAt: Set<number>
  failedAt: Set<number>
  /**
   * How many completions each week can earn on, keyed by the week's first index:
   * the week's (possibly prorated) target. Completions beyond it still count as
   * completions but earn nothing, so declaring a target lower than what you
   * actually do cannot buy points.
   */
  earnCap: Map<number, number>
}

/**
 * Required completions for a week the habit is only tracked for part of, so a
 * habit that starts or is archived mid-week is not judged on the whole week.
 */
const proratedTarget = (target: number, trackedDays: number): number =>
  Math.max(1, Math.min(target, Math.round((target * trackedDays) / DAYS_PER_WEEK)))

/**
 * Walk one week of a weekly-goal habit and record when it was decided:
 * satisfied on the day the target was reached, or failed on the day the target
 * became unreachable (completions plus days that could still become completions
 * fall short). Skipped days consume the week's capacity.
 */
const resolveWeek = (
  plan: HabitPlan,
  trackedStart: number,
  trackedEnd: number,
  tEff: number
): void => {
  const length = trackedEnd - trackedStart + 1

  // Suffix counts of still-winnable days, so the elimination test is O(1) per day.
  const potentialAfter = new Array<number>(length + 1).fill(0)
  for (let offset = length - 1; offset >= 0; offset--) {
    potentialAfter[offset] =
      potentialAfter[offset + 1] + (isPotential(plan.stateAt(trackedStart + offset)) ? 1 : 0)
  }

  let completed = 0
  for (let offset = 0; offset < length; offset++) {
    const index = trackedStart + offset
    if (plan.stateAt(index) === 'completed') completed++
    if (completed >= tEff) {
      plan.satisfiedAt.add(index)
      return
    }
    if (completed + potentialAfter[offset + 1] < tEff) {
      plan.failedAt.add(index)
      return
    }
  }
  // Undecided: the week can still be met (only reachable for the current week,
  // or while unlogged days are inside the grace period).
}

/**
 * Daily series of the habit score for the current calendar year.
 *
 * Each point carries `ledger` (cumulative lifetime points) and `score` (Form,
 * 0-100, over the trailing 30 days). Points before January 1 are accumulated but
 * not emitted, so the series has no discontinuity at the turn of the year.
 *
 * A habit enters the score on its **first log**, not its creation date, and leaves
 * it on its archive date; its ledger is frozen from then on rather than erased.
 */
export const calculateTotalScores = (
  habits: Habit[],
  logs: HabitLog[],
  weights: HabitWeight[] = [],
  firstDayOfWeek = 0
): ChartData[] => {
  const today = startOfDay(new Date())
  const displayStart = new Date(today.getFullYear(), 0, 1)

  const firstLog = new Map<number, Date>()
  for (const log of logs) {
    const day = parseLocalDay(log.date)
    const existing = firstLog.get(log.habit_id)
    if (!existing || day < existing) firstLog.set(log.habit_id, day)
  }

  const scored = habits.filter((h) => firstLog.has(h.id))
  if (scored.length === 0) return []

  // Day 0 is the earliest of January 1 and any habit's first log, so every
  // habit's counters are warm by the time the emitted range starts.
  let start = displayStart
  for (const habit of scored) {
    const first = firstLog.get(habit.id)!
    if (first < start) start = first
  }

  const totalDays = daysBetween(start, today) + 1
  const todayIdx = totalDays - 1
  const dates: string[] = []
  const cursor = new Date(start)
  for (let index = 0; index < totalDays; index++) {
    dates.push(formatDate(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }

  const logStates = new Map<string, number>()
  for (const log of logs) logStates.set(`${log.habit_id}|${log.date}`, log.state)

  const stepsByHabit = new Map<number, HabitWeight[]>()
  for (const step of weights) {
    const list = stepsByHabit.get(step.habit_id)
    if (list) list.push(step)
    else stepsByHabit.set(step.habit_id, [step])
  }
  for (const list of stepsByHabit.values()) {
    list.sort((a, b) => a.effective_from.localeCompare(b.effective_from))
  }

  /** `dates` only covers up to today; later days are addressed arithmetically. */
  const dateAt = (index: number): string => {
    if (index >= 0 && index < dates.length) return dates[index]
    const day = new Date(start)
    day.setDate(day.getDate() + index)
    return formatDate(day)
  }

  const plans: HabitPlan[] = scored.map((habit) => {
    const target = Math.min(DAILY_TARGET_PER_WEEK, Math.max(1, habit.target_per_week))
    const firstIdx = daysBetween(start, firstLog.get(habit.id)!)
    const lastIdx = habit.archived_at
      ? daysBetween(start, parseLocalDay(habit.archived_at))
      : Number.POSITIVE_INFINITY

    const plan: HabitPlan = {
      habit,
      target,
      daily: isDailyHabit(target),
      firstIdx,
      lastIdx,
      steps: stepsByHabit.get(habit.id) ?? [],
      satisfiedAt: new Set<number>(),
      failedAt: new Set<number>(),
      earnCap: new Map<number, number>(),
      stateAt: (index: number): DayState => {
        if (index < firstIdx || index > lastIdx) return 'untracked'
        const logged = logStates.get(`${habit.id}|${dateAt(index)}`)
        if (logged === HABIT_STATUS_COMPLETED) return 'completed'
        if (logged === HABIT_STATUS_SKIPPED) return 'skipped'
        if (logged === HABIT_STATUS_MISSED) return 'missed'
        if (index > todayIdx) return 'future'
        // An unlogged day is neutral for a couple of days, so backfilling is
        // possible, and counts as missed after that - otherwise walking away
        // from the app would cost nothing.
        return index >= todayIdx - GRACE_DAYS ? 'open' : 'missed'
      }
    }

    // Every habit needs its weekly earn caps; only weekly goals need their weeks
    // resolved into met / lost.
    const firstWeek = startOfWeek(parseLocalDay(dateAt(Math.max(0, firstIdx))), firstDayOfWeek)
    let weekStartIdx = daysBetween(start, firstWeek)
    while (weekStartIdx <= todayIdx) {
      const trackedStart = Math.max(weekStartIdx, firstIdx)
      const trackedEnd = Math.min(weekStartIdx + DAYS_PER_WEEK - 1, lastIdx)
      if (trackedEnd >= trackedStart) {
        const tEff = proratedTarget(target, trackedEnd - trackedStart + 1)
        plan.earnCap.set(weekStartIdx, tEff)
        if (!plan.daily) resolveWeek(plan, trackedStart, trackedEnd, tEff)
      }
      weekStartIdx += DAYS_PER_WEEK
    }

    return plan
  })

  // Index of the first day of each day's week, so the pass can find the week a
  // day belongs to without re-deriving it per habit.
  const weekStartOf = new Array<number>(totalDays).fill(0)
  for (let index = 0; index < totalDays; index++) {
    weekStartOf[index] = daysBetween(
      start,
      startOfWeek(parseLocalDay(dates[index]), firstDayOfWeek)
    )
  }

  const ledgers = new Map<number, number>(plans.map((p) => [p.habit.id, 0]))
  const equities = new Map<number, number>(plans.map((p) => [p.habit.id, 0]))
  const stepCursors = new Map<number, number>(plans.map((p) => [p.habit.id, 0]))
  /** Completions already earned on in the habit's current week. */
  const earnedThisWeek = new Map<number, number>(plans.map((p) => [p.habit.id, 0]))
  const currentWeek = new Map<number, number>(plans.map((p) => [p.habit.id, Number.NaN]))

  const dailyLedger = new Array<number>(totalDays).fill(0)
  const dailyNet = new Array<number>(totalDays).fill(0)
  const dailyAvailable = new Array<number>(totalDays).fill(0)

  for (let index = 0; index < totalDays; index++) {
    const date = dates[index]
    let ledgerTotal = 0

    for (const plan of plans) {
      const { habit, target, daily } = plan
      const state = plan.stateAt(index)

      // Advance the weight timeline to the latest step effective by this day.
      // Days before the first step use that step's weight.
      let step = stepCursors.get(habit.id)!
      while (step + 1 < plan.steps.length && plan.steps[step + 1].effective_from <= date) step++
      stepCursors.set(habit.id, step)
      const weight = plan.steps[step]?.weight ?? habit.weight

      if (state !== 'untracked') {
        dailyAvailable[index] += (GAIN_PER_COMPLETED_DAY * weight * target) / DAYS_PER_WEEK

        const week = weekStartOf[index]
        if (currentWeek.get(habit.id) !== week) {
          currentWeek.set(habit.id, week)
          earnedThisWeek.set(habit.id, 0)
        }

        if (state === 'completed') {
          // A habit earns on at most `target` days a week. Doing more is fine,
          // it just does not pay - so a target below what you actually do earns
          // less, never more.
          const earned = earnedThisWeek.get(habit.id)!
          if (earned < (plan.earnCap.get(week) ?? target)) {
            const gain = GAIN_PER_COMPLETED_DAY * weight
            ledgers.set(habit.id, ledgers.get(habit.id)! + gain)
            equities.set(habit.id, equities.get(habit.id)! + gain)
            dailyNet[index] += gain
            earnedThisWeek.set(habit.id, earned + 1)
          }
        }

        // Daily habits are decided per day; weekly goals per week, on the index
        // `resolveWeek` picked out.
        const failed = daily ? state === 'missed' : plan.failedAt.has(index)
        if (failed) {
          const penalty = failurePenalty(weight, equities.get(habit.id)!)
          const before = ledgers.get(habit.id)!
          // The ledger floors at zero, so a penalty can never cost more than
          // the points that exist.
          const after = Math.max(0, before - penalty)
          ledgers.set(habit.id, after)
          equities.set(habit.id, 0)
          dailyNet[index] -= before - after
        }
      }

      ledgerTotal += ledgers.get(habit.id)!
    }

    dailyLedger[index] = ledgerTotal
  }

  // Trailing-window sums for Form, via prefix sums.
  const netPrefix = new Array<number>(totalDays + 1).fill(0)
  const availablePrefix = new Array<number>(totalDays + 1).fill(0)
  for (let index = 0; index < totalDays; index++) {
    netPrefix[index + 1] = netPrefix[index] + dailyNet[index]
    availablePrefix[index + 1] = availablePrefix[index] + dailyAvailable[index]
  }

  const firstEmitted = Math.max(0, daysBetween(start, displayStart))
  const chartData: ChartData[] = []
  for (let index = firstEmitted; index < totalDays; index++) {
    const windowStart = Math.max(0, index - FORM_WINDOW_DAYS + 1)
    const net = netPrefix[index + 1] - netPrefix[windowStart]
    const available = availablePrefix[index + 1] - availablePrefix[windowStart]
    const form = available > 0 ? Math.min(100, Math.max(0, (net / available) * 100)) : 0

    chartData.push({
      date: dates[index],
      score: Math.round(form * 10) / 10,
      ledger: Math.round(dailyLedger[index] * 100) / 100
    })
  }

  return chartData
}
