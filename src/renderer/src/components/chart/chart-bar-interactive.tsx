import * as React from 'react'
import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis } from 'recharts'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent
} from '@/components/ui/chart'
import { ChartData } from '@/types/chartData'

const chartConfig = {
  score: {
    label: 'form',
    color: 'var(--chart-4)'
  }
} satisfies ChartConfig

export default function Component({
  title,
  description,
  chartData,
  score,
  ledger
}: {
  title: string
  description: string
  chartData: ChartData[]
  /** Form today: 0-100 over the trailing 30 days. */
  score: number
  /** Cumulative lifetime points. */
  ledger: number
}): JSX.Element {
  const [activeChart] = React.useState<keyof typeof chartConfig>('score')

  const averageScore = React.useMemo(() => {
    if (chartData.length === 0) return 0
    const sum = chartData.reduce((acc, point) => acc + point.score, 0)
    return Math.round((sum / chartData.length) * 10) / 10
  }, [chartData])

  return (
    <Card>
      <CardHeader className="flex flex-col items-stretch space-y-0 border-b p-0 sm:flex-row">
        <div className="flex flex-1 flex-col justify-center gap-1 px-6 py-5 sm:py-6">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        <div className="flex">
          <span className="relative z-30 flex flex-1 flex-col justify-center gap-1 border-t px-6 py-4 text-left even:border-l data-[active=true]:bg-muted/50 sm:border-l sm:border-t-0 sm:px-8 sm:py-6">
            <span className="text-xs text-muted-foreground" title="Trailing 30 days, 0-100">
              form
            </span>
            <span className="text-lg font-bold leading-none sm:text-3xl">{score}</span>
          </span>
          <span className="relative z-30 flex flex-1 flex-col justify-center gap-1 border-t border-l px-6 py-4 text-left sm:border-t-0 sm:px-8 sm:py-6">
            <span className="text-xs text-muted-foreground">average</span>
            <span className="text-lg font-bold leading-none sm:text-3xl">{averageScore}</span>
          </span>
          <span className="relative z-30 flex flex-1 flex-col justify-center gap-1 border-t border-l px-6 py-4 text-left sm:border-t-0 sm:px-8 sm:py-6">
            <span className="text-xs text-muted-foreground" title="Lifetime points earned">
              points
            </span>
            <span className="text-lg font-bold leading-none sm:text-3xl">{ledger}</span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="px-2 sm:p-6">
        <ChartContainer config={chartConfig} className="aspect-auto h-[250px] w-full">
          <BarChart
            accessibilityLayer
            data={chartData}
            margin={{
              left: 12,
              right: 12
            }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={32}
              tickFormatter={(value) => {
                const date = new Date(value)
                return date.toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric'
                })
              }}
            />
            <ReferenceLine
              y={averageScore}
              stroke="var(--color-score)"
              strokeDasharray="3 3"
              label={{ value: 'avg', position: 'right', fill: 'var(--color-score)', fontSize: 11 }}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  className="w-[150px]"
                  nameKey="score"
                  labelFormatter={(value) => {
                    return new Date(value).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric'
                    })
                  }}
                />
              }
            />
            <Bar dataKey={activeChart} fill={`var(--color-${activeChart})`} />
          </BarChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}
