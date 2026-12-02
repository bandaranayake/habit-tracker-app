/**
 * One step in a habit's weight timeline: the weight that applies from
 * `effective_from` (a `"YYYY-MM-DD"` date) until the next step.
 *
 * The score is a cumulative ledger replayed from the logs, so weights are
 * effective-dated: changing a habit's weight today never rewrites the points it
 * already earned.
 */
export interface HabitWeight {
  habit_id: number
  effective_from: string
  weight: number
}
