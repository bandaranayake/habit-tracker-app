export interface Habit {
  id: number
  name: string
  color: string
  /** 1 = active (tracked), 2 = archived. Deleted habits are never sent here. */
  status: number
  /** The habit's current weight. The full timeline lives in `HabitWeight[]`. */
  weight: number
  /** Required completions per week, 1-7. `7` is a daily habit (expected every day). */
  target_per_week: number
  /** `YYYY-MM-DD` the habit was archived on, or `null` while it is active. */
  archived_at: string | null
  /** User-controlled list position; lower sorts first. */
  sort_order: number
  current_streak: number
  longest_streak: number
  completion_rate: number
  created_at: string
}
