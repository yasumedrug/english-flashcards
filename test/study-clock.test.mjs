import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createEmptyCard, Rating, State } from 'ts-fsrs'
import { nextReview, studyStart, availableAt, legacyScheduler } from '../src/studyClock.ts'
import { db, defaultSettings, parseTsv, rateCard, getTodayPlan, createBackup, restoreBackup, reconcileReviewCards } from '../src/data.ts'

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute)
const now = at(20, 9)
const notes = parseTsv(await readFile(new URL('../cards.tsv', import.meta.url), 'utf8'))
  .filter(n => ['expr_0093', 'expr_0001'].includes(n.card_id))
const pick = id => notes.find(n => n.card_id === id)
const initial = { note: pick('expr_0001'), direction: 'ja_to_en', isNew: true }

test('short steps and lapse use minute delays, graduates use study days', () => {
  const first = grade => nextReview(createEmptyCard(now), now, grade)
  for (const [grade, minutes] of [[Rating.Again,1],[Rating.Hard,6],[Rating.Good,10]]) {
    assert.deepEqual(first(grade).due, at(20, 9, minutes))
  }
  assert.equal(first(Rating.Easy).state, State.Review)
  const good = first(Rating.Good)
  const learned = nextReview(good, good.due, Rating.Good)
  assert.equal(learned.state, State.Review)
  assert.deepEqual(learned.due, at(21, 4))
  const missed = nextReview(learned, learned.due, Rating.Again)
  assert.equal(missed.state, State.Relearning)
  assert.deepEqual(missed.due, at(21, 4, 10))
  assert.equal(nextReview(missed, missed.due, Rating.Good).state, State.Review)
})

test('4am local boundary controls elapsed days and legacy review availability', () => {
  const late = at(20, 23, 55)
  const first = nextReview(createEmptyCard(late), late, Rating.Good)
  assert.deepEqual(first.due, at(21, 0, 5))
  assert.equal(nextReview(first, at(21, 3, 59), Rating.Good).elapsed_days, 0)
  assert.equal(nextReview(first, at(21, 4), Rating.Good).elapsed_days, 1)
  const step = nextReview(first, at(21, 3, 59), Rating.Again)
  assert.deepEqual(step.due, at(21, 4))
  assert.deepEqual(studyStart(at(1, 3)), new Date(2026,10,30,4))
  const review = nextReview(first, first.due, Rating.Good)
  assert.deepEqual(availableAt(review, at(24, 18)), at(24, 4))
  assert.deepEqual(availableAt(first, first.due), first.due)
})

test('steps preempt P1 only when due, survive daily limit and repair from logs', async () => {
  await db.notes.bulkPut(notes)
  await rateCard(initial, Rating.Good, 500, now)
  const p1 = { ...initial, note: pick('expr_0093') }
  await rateCard(p1, Rating.Easy, 600, at(5,15))
  assert.equal((await getTodayPlan(at(20,9,9))).candidate.note.card_id, 'expr_0093')
  assert.equal((await getTodayPlan(at(20,9,10))).candidate.note.card_id, 'expr_0001')
  await db.settings.put({...defaultSettings, totalLimit:1})
  const early = await getTodayPlan(at(20,9,2))
  assert.equal(early.candidate.note.card_id, 'expr_0001')
  await rateCard(early.candidate, Rating.Good, 400, at(20,9,2))
  const end = await getTodayPlan(at(21,3,59))
  assert.equal(end.studied, 1)
  assert.equal(end.newStudied, 1)
  assert.equal(end.complete, true)
  assert.equal((await getTodayPlan(at(21,4))).studied, 0)
  const backup = await createBackup()
  await restoreBackup(JSON.parse(JSON.stringify(backup)))
  await db.reviewCards.clear()
  await reconcileReviewCards()
  assert.deepEqual(await db.reviewCards.toArray(), backup.reviewCards)
  assert.deepEqual(await db.reviewLogs.toArray(), backup.reviewLogs)
})

test('learn ahead never pulls tomorrow’s step into today', async () => {
  await db.reviewLogs.clear()
  await db.reviewCards.clear()
  await db.notes.put(initial.note)
  const late = at(28,3,58)
  await rateCard(initial, Rating.Good, 100, late)
  await db.suspendedNotes.put({ noteId:'expr_0093', suspendedAt:late.toISOString() })
  assert.equal((await getTodayPlan(late)).candidate, null)
  assert.equal((await getTodayPlan(at(28,4))).candidate.note.card_id, 'expr_0001')
})

test('preview matches the saved due time for all four grades', async () => {
  for (const rating of [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]) {
    await db.reviewLogs.clear()
    await db.reviewCards.clear()
    const expected = nextReview(createEmptyCard(now), now, rating)
    const due = await rateCard(initial, rating, 500, now)
    assert.deepEqual(due, expected.due)
    assert.deepEqual((await db.reviewCards.toArray())[0].fsrsCard, expected)
    assert.equal((await db.reviewLogs.toArray())[0].nextDue, expected.due.toISOString())
  }
})

test('speaking profile shortens easy intervals and caps every grade at 180 days', () => {
  let card = createEmptyCard(now)
  for (const days of [3, 14, 52, 167, 180, 180]) {
    const time = card.due
    card = nextReview(card, time, Rating.Easy)
    assert.equal(card.scheduled_days, days)
    assert.deepEqual(card.due, studyStart(time, days))
  }
  for (const grade of [Rating.Hard, Rating.Good, Rating.Easy]) {
    const next = nextReview(card, card.due, grade)
    assert.equal(next.scheduled_days, 180)
    assert.deepEqual(next.due, studyStart(card.due, 180))
  }
})

test('legacy long intervals are capped in the queue only and mixed logs replay correctly', async () => {
  await db.reviewLogs.clear()
  await db.reviewCards.clear()
  await db.notes.put(initial.note)
  const noteId = initial.note.card_id
  const cardId = noteId + ':ja_to_en'
  let old = createEmptyCard(now)
  for (let i = 0; i < 3; i++) {
    const time = old.due
    old = legacyScheduler.next(old, time, Rating.Easy).card
    await db.reviewLogs.add({ cardId, noteId, direction:initial.direction, reviewedAt: time.toISOString(),
      rating:Rating.Easy, responseTimeMs:500, previousDue:i ? time.toISOString() : null, nextDue:old.due.toISOString() })
  }
  assert.ok(old.scheduled_days > 180)
  await reconcileReviewCards()
  const due = studyStart(old.last_review, 180)
  const before = await createBackup()
  assert.notEqual((await getTodayPlan(new Date(+due - 1))).candidate?.note.card_id, noteId)
  const plan = await getTodayPlan(due)
  assert.equal(plan.candidate.note.card_id, noteId)
  assert.deepEqual(plan.candidate.review.fsrsCard, old)
  assert.deepEqual(await db.reviewLogs.toArray(), before.reviewLogs)
  await rateCard(plan.candidate, Rating.Good, 500, due)
  const saved = await db.reviewCards.get(cardId)
  assert.equal(saved.fsrsCard.scheduled_days, 180)
  await db.reviewCards.delete(cardId)
  await reconcileReviewCards()
  assert.deepEqual(await db.reviewCards.get(cardId), saved)
})
