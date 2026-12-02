import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Settings as SettingsIcon } from 'lucide-react'
import { CardHeader, CardTitle, Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { formatDate, getAdjacentMonth } from './utils/date'
import {
  HABIT_ACTIVE,
  HABIT_ARCHIVED,
  HABIT_COLORS,
  HABIT_STATUS_COMPLETED,
  clampWeight
} from './utils/constant'
import { HabitLog } from './interfaces/habitLog'
import { Habit } from './interfaces/habit'
import { HabitWeight } from './interfaces/habitWeight'
import { LoadingSpinner } from '@/components/ui/loadingSpinner'
import { calculateCompletionRate, calculateStreak, getLongestStreak } from './utils/math'
import { calculateTotalScores } from './utils/score'
import { HabitCard } from '@/components/cards/habitCard'
import { AddHabitCard } from '@/components/cards/addHabitCard'
import { ArchivedHabitsCard } from '@/components/cards/archivedHabitsCard'
import { CalendarCard } from '@/components/cards/calendarCard'
import { HabitLoggerCard } from '@/components/cards/habitLoggerCard'
import { UndoSnackbar } from '@/components/UndoSnackbar'
import { SettingsView } from '@/components/SettingsView'
import { StatsView } from '@/components/StatsView'
import BarChart from './components/chart/chart-bar-interactive'
import { ChartData } from './types/chartData'
import { useSettings } from '@/context/SettingsContext'
import { habitAPI } from '@/lib/native'

/** How long the "Habit deleted" undo prompt stays before the delete is committed. */
const DELETE_UNDO_MS = 6000

type View = 'home' | 'settings' | 'stats'

interface PendingDelete {
  habit: Habit
  records: HabitLog[]
}

/** Recompute a habit's cached stats from the full log set. */
const withRecomputedStats = (
  habit: Habit,
  allRecords: HabitLog[],
  firstDayOfWeek: number
): Habit => {
  const habitRecords = allRecords.filter((r) => r.habit_id === habit.id)
  return {
    ...habit,
    current_streak: calculateStreak(habitRecords, habit.target_per_week, firstDayOfWeek),
    longest_streak: getLongestStreak(habitRecords, habit.target_per_week, firstDayOfWeek),
    completion_rate: calculateCompletionRate(habitRecords)
  }
}

const statsChanged = (a: Habit, b: Habit): boolean =>
  a.current_streak !== b.current_streak ||
  a.longest_streak !== b.longest_streak ||
  a.completion_rate !== b.completion_rate

/**
 * Everything shown once the database is unlocked. Split out from `App` so it
 * mounts fresh (and only) after unlock, letting it read `SettingsProvider`
 * unconditionally instead of gating that hook on lock state.
 */
function AuthenticatedApp(): JSX.Element {
  const { firstDayOfWeek, dateFormat } = useSettings()
  const [view, setView] = useState<View>('home')
  const [habits, setHabits] = useState<Habit[]>([])
  const [records, setRecords] = useState<HabitLog[]>([])
  const [weights, setWeights] = useState<HabitWeight[]>([])
  const [chartData, setChartData] = useState<ChartData[]>([])
  const [newHabitName, setNewHabitName] = useState<string>('')
  const [currentDate, setCurrentDate] = useState(new Date())
  const [selectedDate, setSelectedDate] = useState<Date | null>(new Date())
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const deleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [draggingId, setDraggingId] = useState<number | null>(null)

  const activeHabits = useMemo(() => habits.filter((h) => h.status === HABIT_ACTIVE), [habits])
  const archivedHabits = useMemo(() => habits.filter((h) => h.status === HABIT_ARCHIVED), [habits])

  const loadHabits = useCallback(async (): Promise<void> => {
    setIsLoading(true)
    setLoadError(null)
    try {
      const [loadedHabits, loadedLogs, loadedWeights] = await Promise.all([
        habitAPI.getAllHabits(),
        habitAPI.getAllHabitLogs(),
        habitAPI.getAllHabitWeights()
      ])

      // Reconcile the denormalized caches against the source-of-truth logs and
      // persist any drift so every habit's stats are trustworthy.
      const reconciled = loadedHabits.map((h) => withRecomputedStats(h, loadedLogs, firstDayOfWeek))
      await Promise.all(
        reconciled.map((h) => {
          const original = loadedHabits.find((o) => o.id === h.id)
          if (original && statsChanged(original, h)) {
            return habitAPI.updateHabit(h.id, h.current_streak, h.longest_streak, h.completion_rate)
          }
          return undefined
        })
      )

      setRecords(loadedLogs)
      setWeights(loadedWeights)
      setHabits(reconciled)
    } catch (error) {
      console.error(error)
      setLoadError('Could not load your habits. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }, [firstDayOfWeek])

  useEffect(() => {
    loadHabits()
  }, [loadHabits])

  useEffect(() => {
    if (!isLoading && !loadError) {
      // Archived habits stay in the score: their ledger is frozen at the archive
      // date rather than erased from history.
      setChartData(calculateTotalScores(habits, records, weights, firstDayOfWeek))
    }
  }, [isLoading, loadError, records, habits, weights, firstDayOfWeek])

  // Clear a still-running undo timer if the component goes away.
  useEffect(() => {
    return (): void => {
      if (deleteTimer.current) clearTimeout(deleteTimer.current)
    }
  }, [])

  const addHabit = (): void => {
    const habitName = newHabitName.trim()
    if (!habitName) return

    habitAPI
      .addHabit(habitName, HABIT_COLORS[activeHabits.length % HABIT_COLORS.length])
      .then(() => loadHabits())
      .then(() => setNewHabitName(''))
      .catch((error) => console.error(error))
  }

  const commitDelete = (habitId: number): void => {
    habitAPI.removeHabit(habitId).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const clearDeleteTimer = (): void => {
    if (deleteTimer.current) {
      clearTimeout(deleteTimer.current)
      deleteTimer.current = null
    }
  }

  // Deferred delete: the habit leaves the UI immediately, but the database
  // soft-delete only fires once the undo window closes.
  const removeHabit = (habitId: number): void => {
    // Only one delete can be pending; commit any earlier one first.
    clearDeleteTimer()
    if (pendingDelete) commitDelete(pendingDelete.habit.id)

    const habit = habits.find((h) => h.id === habitId)
    if (!habit) return
    const habitRecords = records.filter((r) => r.habit_id === habitId)

    setHabits((prev) => prev.filter((h) => h.id !== habitId))
    setRecords((prev) => prev.filter((r) => r.habit_id !== habitId))
    setPendingDelete({ habit, records: habitRecords })

    deleteTimer.current = setTimeout(() => {
      deleteTimer.current = null
      setPendingDelete(null)
      commitDelete(habitId)
    }, DELETE_UNDO_MS)
  }

  const undoDelete = (): void => {
    if (!pendingDelete) return
    clearDeleteTimer()
    const { habit, records: restored } = pendingDelete
    setHabits((prev) => [...prev, habit].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id))
    setRecords((prev) => [...prev, ...restored])
    setPendingDelete(null)
  }

  const dismissDelete = (): void => {
    if (!pendingDelete) return
    clearDeleteTimer()
    commitDelete(pendingDelete.habit.id)
    setPendingDelete(null)
  }

  const archiveHabit = (habitId: number): void => {
    const archivedAt = formatDate(new Date())
    setHabits((prev) =>
      prev.map((h) =>
        h.id === habitId ? { ...h, status: HABIT_ARCHIVED, archived_at: archivedAt } : h
      )
    )
    habitAPI.archiveHabit(habitId).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const unarchiveHabit = (habitId: number): void => {
    setHabits((prev) =>
      prev.map((h) => (h.id === habitId ? { ...h, status: HABIT_ACTIVE, archived_at: null } : h))
    )
    habitAPI.unarchiveHabit(habitId).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const handleReorderDragStart = (id: number): void => setDraggingId(id)

  // Live reorder: as the dragged row passes over another, splice it into that
  // slot. Only active habits participate; archived ones keep their order.
  const handleReorderDragEnter = (id: number): void => {
    if (draggingId == null || draggingId === id) return
    setHabits((prev) => {
      const active = prev.filter((h) => h.status === HABIT_ACTIVE)
      const rest = prev.filter((h) => h.status !== HABIT_ACTIVE)
      const from = active.findIndex((h) => h.id === draggingId)
      const to = active.findIndex((h) => h.id === id)
      if (from === -1 || to === -1 || from === to) return prev
      const next = [...active]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return [...next, ...rest]
    })
  }

  const handleReorderDragEnd = (): void => {
    setDraggingId(null)
    const orderedIds = habits.map((h) => h.id)
    setHabits((prev) => prev.map((h, index) => ({ ...h, sort_order: index })))
    habitAPI.reorderHabits(orderedIds).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  // A weight change applies from today forward; points already earned keep the
  // weight they were earned at.
  const setHabitWeight = (habitId: number, rawWeight: number): void => {
    const weight = clampWeight(rawWeight)
    const effectiveFrom = formatDate(new Date())
    setHabits((prev) => prev.map((h) => (h.id === habitId ? { ...h, weight } : h)))
    setWeights((prev) => [
      ...prev.filter((w) => !(w.habit_id === habitId && w.effective_from === effectiveFrom)),
      { habit_id: habitId, effective_from: effectiveFrom, weight }
    ])
    habitAPI.setHabitWeight(habitId, weight, effectiveFrom).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const setHabitTarget = (habitId: number, targetPerWeek: number): void => {
    // Changing the goal changes how streaks/score are measured, so recompute
    // this habit's cached stats from its logs.
    setHabits((prev) =>
      prev.map((h) =>
        h.id === habitId
          ? withRecomputedStats({ ...h, target_per_week: targetPerWeek }, records, firstDayOfWeek)
          : h
      )
    )
    habitAPI.setHabitTarget(habitId, targetPerWeek).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const editHabit = (habitId: number, name: string, color: string): void => {
    setHabits((prev) => prev.map((h) => (h.id === habitId ? { ...h, name, color } : h)))
    habitAPI.updateHabitDetails(habitId, name, color).catch((error) => {
      console.error(error)
      loadHabits()
    })
  }

  const mergeHabitLog = (
    habitRecords: HabitLog[],
    habitId: number,
    date: string,
    state: number
  ): HabitLog[] => {
    const index = habitRecords.findIndex((record) => record.date === date)
    if (index !== -1) {
      const updated = [...habitRecords]
      updated[index] = { ...updated[index], state }
      return updated
    }
    return [...habitRecords, { id: 0, habit_id: habitId, date, state }]
  }

  const updateHabitRecord = (habit: Habit, date: string, state: number): void => {
    const habitId = habit.id
    const habitRecords = records.filter((record) => record.habit_id === habitId)
    const updatedRecords = mergeHabitLog(habitRecords, habitId, date, state)

    const currentStreak = calculateStreak(updatedRecords, habit.target_per_week, firstDayOfWeek)
    const longestStreak = getLongestStreak(updatedRecords, habit.target_per_week, firstDayOfWeek)
    const completionRate = calculateCompletionRate(updatedRecords)

    habitAPI
      .updateHabitLog(habitId, date, state)
      .then(() => habitAPI.updateHabit(habitId, currentStreak, longestStreak, completionRate))
      .then(() => {
        setRecords((prev) => [
          ...prev.filter((record) => record.habit_id !== habitId),
          ...updatedRecords
        ])
        setHabits((prev) =>
          prev.map((h) =>
            h.id === habitId
              ? {
                  ...h,
                  current_streak: currentStreak,
                  longest_streak: longestStreak,
                  completion_rate: completionRate
                }
              : h
          )
        )
      })
      .catch((error) => console.error(error))
  }

  const markAllComplete = (date: string): void => {
    if (!date) return
    activeHabits.forEach((habit) => {
      const record = records.find((r) => r.habit_id === habit.id && r.date === date)
      if (record?.state !== HABIT_STATUS_COMPLETED) {
        updateHabitRecord(habit, date, HABIT_STATUS_COMPLETED)
      }
    })
  }

  const navigateMonth = (direction: 'prev' | 'next'): void => {
    setCurrentDate((prev) => getAdjacentMonth(prev, direction))
  }

  return (
    <div className="max-w-7xl mx-auto p-6 space-y-6">
      <div className="relative text-center">
        <h1 className="text-3xl font-bold mb-2">Habit Tracker</h1>
        <p className="text-muted-foreground">Track your daily habits and build consistency</p>
        <div className="absolute right-0 top-0 flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0"
            onClick={() => setView(view === 'stats' ? 'home' : 'stats')}
            title="Stats"
            aria-label="Stats"
          >
            <BarChart3 className="w-4 h-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0"
            onClick={() => setView(view === 'settings' ? 'home' : 'settings')}
            title="Settings"
            aria-label="Settings"
          >
            <SettingsIcon className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {view === 'settings' && <SettingsView onBack={() => setView('home')} />}
      {view === 'stats' && (
        <StatsView
          habits={habits}
          records={records}
          firstDayOfWeek={firstDayOfWeek}
          onBack={() => setView('home')}
        />
      )}
      {view === 'home' && (
        <>
          {isLoading && <LoadingSpinner />}

          {!isLoading && loadError && (
            <div className="flex flex-col items-center gap-3 py-12">
              <p className="text-destructive">{loadError}</p>
              <Button onClick={() => loadHabits()}>Retry</Button>
            </div>
          )}

          {!isLoading && !loadError && (
            <div className="mx-auto p-6 space-y-6">
              <AddHabitCard
                habitName={newHabitName}
                setHabitName={setNewHabitName}
                addHabit={addHabit}
              />
              <CardHeader>
                <CardTitle>Your Habits</CardTitle>
              </CardHeader>
              <Card>
                <CardContent>
                  <div className="space-y-3">
                    {activeHabits.map((habit) => (
                      <HabitCard
                        key={habit.id}
                        habit={habit}
                        removeHabit={removeHabit}
                        archiveHabit={archiveHabit}
                        setHabitWeight={setHabitWeight}
                        setHabitTarget={setHabitTarget}
                        editHabit={editHabit}
                        isDragging={draggingId === habit.id}
                        onDragStart={() => handleReorderDragStart(habit.id)}
                        onDragEnter={() => handleReorderDragEnter(habit.id)}
                        onDragEnd={handleReorderDragEnd}
                      />
                    ))}
                    {activeHabits.length === 0 && (
                      <p className="text-center text-muted-foreground py-4">
                        {archivedHabits.length > 0
                          ? 'No active habits. Unarchive one below or add a new habit above.'
                          : 'No habits yet. Add your first habit above!'}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>

              {archivedHabits.length > 0 && (
                <ArchivedHabitsCard
                  habits={archivedHabits}
                  onUnarchive={unarchiveHabit}
                  onDelete={removeHabit}
                />
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <CalendarCard
                  currentDate={currentDate}
                  selectedDate={selectedDate}
                  habits={activeHabits}
                  records={records}
                  firstDayOfWeek={firstDayOfWeek}
                  onNavigateMonth={navigateMonth}
                  onSelectDate={setSelectedDate}
                />
                <HabitLoggerCard
                  selectedDate={selectedDate}
                  habits={activeHabits}
                  records={records}
                  firstDayOfWeek={firstDayOfWeek}
                  dateFormat={dateFormat}
                  onUpdateRecord={updateHabitRecord}
                  onMarkAllComplete={markAllComplete}
                />
              </div>
              <div className="mt-12">
                <BarChart
                  title={'Habit Score'}
                  description="Form over the trailing 30 days, with lifetime points, for the current year"
                  chartData={chartData}
                  score={chartData.at(-1)?.score ?? 0}
                  ledger={chartData.at(-1)?.ledger ?? 0}
                />
              </div>
            </div>
          )}
        </>
      )}

      {pendingDelete && (
        <UndoSnackbar
          message={`Deleted "${pendingDelete.habit.name}"`}
          onUndo={undoDelete}
          onDismiss={dismissDelete}
        />
      )}
    </div>
  )
}

export default AuthenticatedApp
