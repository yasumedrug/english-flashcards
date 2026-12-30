import { fsrs, State, type Card, type Grade } from 'ts-fsrs'

export const targetRetention = 0.95
export const maxReviewDays = 180
export const legacyScheduler = fsrs({ request_retention: 0.9 })
export const scheduler = fsrs({
  request_retention: targetRetention,
  maximum_interval: maxReviewDays,
  learning_steps: ['1m', '10m'],
  relearning_steps: ['10m'],
})

export function studyStart(time: Date, offset = 0) {
  return new Date(time.getFullYear(), time.getMonth(), time.getDate() + offset - Number(time.getHours() < 4), 4)
}

export function studyDaysBetween(from: Date, to: Date) {
  const ordinal = (time: Date) => {
    const start = studyStart(time)
    return Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()) / 86400000
  }
  return ordinal(to) - ordinal(from)
}

export const inSteps = (card: Card) => card.state === State.Learning || card.state === State.Relearning

// Cap legacy dates in the queue and detail view without rewriting stored history.
export function availableAt(card: Card, due: Date) {
  if (card.state !== State.Review) return due
  const day = studyStart(due)
  if (!card.last_review) return day
  const latest = studyStart(new Date(card.last_review), maxReviewDays)
  return day > latest ? latest : day
}

export function nextReview(card: Card, now: Date, grade: Grade, elapsed = card.last_review
  ? Math.max(0, studyDaysBetween(new Date(card.last_review), now)) : 0, engine = scheduler) {
  // ts-fsrs counts UTC midnights. Align just its calculation input to local
  // study days, keeping the actual review instant in the returned card and log.
  const input = card.last_review ? { ...card, last_review: new Date(+now - elapsed * 86400000) } : card
  const next = engine.next(input, now, grade).card
  if (next.state === State.Review) {
    // ts-fsrs can add 1–2 days after applying the cap to separate grade intervals.
    next.scheduled_days = Math.min(next.scheduled_days, engine.parameters.maximum_interval)
    next.due = studyStart(now, next.scheduled_days)
  } else if (next.due >= studyStart(now, 1)) next.due = studyStart(now, 1)
  return next
}
