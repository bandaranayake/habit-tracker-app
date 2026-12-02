export type ChartData = {
  date: string
  /** Form: 0-100 reading of the trailing 30 days. The charted value. */
  score: number
  /** Cumulative lifetime points on that day. Unbounded. */
  ledger: number
}
