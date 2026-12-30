import { availableAt, inSteps, legacyScheduler, nextReview, scheduler, studyStart } from './studyClock.ts'
import Dexie, { type EntityTable } from 'dexie'
import { createEmptyCard, type Card, type Rating } from 'ts-fsrs'
import { assertRecallHints } from './recallHints.ts'
import { illustrationPath } from './illustrations.ts'
import { scenarioFor } from './scenarios.ts'
import { learningRank, newLearningRank, topLearningOrder } from './learningPriorities.ts'

export type Direction = 'ja_to_en' | 'en_to_ja'
export type Mode = Direction | 'mixed'
export type ReviewRating = Rating.Again | Rating.Hard | Rating.Good | Rating.Easy
export type Note = {
  card_id: string; source_no: string; ja: string; en: string; ipa: string;
  usage: string; nuance: string; example_en: string; example_ipa: string;
  tag: string; scene: string; priority: string; active: string; source_version: string
}
export const editableNoteFields = ['ja', 'en', 'ipa', 'usage', 'nuance', 'example_en', 'example_ipa'] as const
export type EditableNoteContent = Pick<Note, typeof editableNoteFields[number]>
export type NoteOverride = { noteId: string; fields: Partial<EditableNoteContent>; updatedAt: string }
export type ReviewCard = { cardId: string; noteId: string; direction: Direction; fsrsCard: Card }
export type ReviewLog = {
  id?: number; cardId: string; noteId: string; direction: Direction;
  reviewedAt: string; rating: ReviewRating; responseTimeMs: number;
  previousDue: string | null; nextDue: string; elapsedStudyDays?: number; scheduleProfile?: 'speaking-v1'
}
export type Settings = { id: 'main'; newLimit: number; totalLimit: number; mode: Mode; jaRatio: number; shuffleSeed?: number }
export type ImportMetadata = { id: 'cards'; importedAt: string; count: number; sourceVersion: string }
export type SuspendedNote = { noteId: string; suspendedAt: string }

class CardsDB extends Dexie {
  notes!: EntityTable<Note, 'card_id'>
  noteOverrides!: EntityTable<NoteOverride, 'noteId'>
  reviewCards!: EntityTable<ReviewCard, 'cardId'>
  reviewLogs!: EntityTable<ReviewLog, 'id'>
  settings!: EntityTable<Settings, 'id'>
  importMetadata!: EntityTable<ImportMetadata, 'id'>
  suspendedNotes!: EntityTable<SuspendedNote, 'noteId'>
  constructor() {
    super('english-flashcards')
    this.version(1).stores({
      notes: 'card_id, scene, tag, active',
      reviewCards: 'cardId, noteId, direction',
      reviewLogs: '++id, cardId, noteId, reviewedAt',
      settings: 'id',
      importMetadata: 'id'
    })
    this.version(2).stores({
      notes: 'card_id, scene, tag, active',
      reviewCards: 'cardId, noteId, direction',
      reviewLogs: '++id, cardId, noteId, reviewedAt',
      settings: 'id',
      importMetadata: 'id',
      suspendedNotes: 'noteId'
    })
    this.version(3).stores({
      notes: 'card_id, scene, tag, active',
      noteOverrides: 'noteId',
      reviewCards: 'cardId, noteId, direction',
      reviewLogs: '++id, cardId, noteId, reviewedAt',
      settings: 'id',
      importMetadata: 'id',
      suspendedNotes: 'noteId'
    })
  }
}
export const db = new CardsDB()
export { scheduler } from './studyClock.ts'
export const defaultSettings: Settings = { id: 'main', newLimit: 8, totalLimit: 40, mode: 'ja_to_en', jaRatio: 70 }
export const cardKey = (noteId: string, direction: Direction) => `${noteId}:${direction}`
export const dateKey = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
const validDate = (value: Date | string | undefined | null): Date | null => {
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(+date) ? date : null
}
const orderHash = (seed: number, id: string): number => {
  let hash = seed | 0
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
  return hash >>> 0
}

function replayLogs(logs: ReviewLog[]): Card | null {
  const ordered = [...logs].sort((a, b) => +new Date(a.reviewedAt) - +new Date(b.reviewedAt) || (a.id ?? 0) - (b.id ?? 0))
  if (!ordered.length) return null
  let card = createEmptyCard<Card>(new Date(ordered[0].reviewedAt))
  for (const log of ordered) {
    const time = new Date(log.reviewedAt)
    card = log.elapsedStudyDays === undefined
      ? legacyScheduler.next(card, time, log.rating).card
      : nextReview(card, time, log.rating, log.elapsedStudyDays, log.scheduleProfile === 'speaking-v1' ? scheduler : legacyScheduler)
  }
  const loggedDue = validDate(ordered.at(-1)?.nextDue)
  return loggedDue ? { ...card, due: loggedDue } : card
}

function reviewNeedsRepair(existing: ReviewCard | undefined, history: ReviewLog[]): boolean {
  if (!existing) return true
  const latest = history.at(-1)!
  const savedDue = validDate(existing.fsrsCard?.due)
  const loggedDue = validDate(latest.nextDue)
  const lastReview = validDate(existing.fsrsCard?.last_review)
  return existing.fsrsCard.reps < history.length || !savedDue || (loggedDue !== null && +savedDue !== +loggedDue) || !lastReview || +lastReview < +new Date(latest.reviewedAt)
}

export async function reconcileReviewCards(): Promise<void> {
  const [cards, logs] = await Promise.all([db.reviewCards.toArray(), db.reviewLogs.toArray()])
  const byCard = new Map(cards.map(card => [card.cardId, card]))
  const groups = new Map<string, ReviewLog[]>()
  for (const log of logs) groups.set(log.cardId, [...(groups.get(log.cardId) ?? []), log])
  const repairs: ReviewCard[] = []
  for (const [cardId, history] of groups) {
    const latest = history.at(-1)!
    const existing = byCard.get(cardId)
    if (!reviewNeedsRepair(existing, history)) continue
    const fsrsCard = replayLogs(history)
    if (fsrsCard) repairs.push({ cardId, noteId: latest.noteId, direction: latest.direction, fsrsCard })
  }
  if (repairs.length) await db.reviewCards.bulkPut(repairs)
}

export function parseTsv(text: string): Note[] {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  const columns = lines.shift()?.split('\t') ?? []
  const required: (keyof Note)[] = ['card_id', 'source_no', 'ja', 'en', 'ipa', 'usage', 'nuance', 'example_en', 'example_ipa', 'tag', 'scene', 'priority', 'active', 'source_version']
  if (required.some(key => !columns.includes(key))) throw new Error('TSVの列が不足しています')
  const ids = new Set<string>()
  const notes = lines.filter(Boolean).map((line, i) => {
    const values = line.split('\t')
    if (values.length !== columns.length) throw new Error(`TSV ${i + 2}行目の列数が違います`)
    const note = Object.fromEntries(required.map(key => [key, values[columns.indexOf(key)].trim()])) as Note
    if (!note.card_id || !note.ja || !note.en || ids.has(note.card_id)) throw new Error(`TSV ${i + 2}行目のIDまたは内容が不正です`)
    ids.add(note.card_id)
    return note
  })
  assertRecallHints(notes)
  return notes
}

export async function importTsv(): Promise<number> {
  // The query also bypasses older installed workers that precached this path.
  // Offline startup already falls back to the notes saved in IndexedDB.
  const response = await fetch(`${import.meta.env?.BASE_URL ?? '/'}data/cards.tsv?fresh=${Date.now()}`, { cache: 'no-store' })
  if (!response.ok) throw new Error(`TSVを取得できません (${response.status})`)
  const notes = parseTsv(await response.text())
  await db.transaction('rw', db.notes, db.importMetadata, async () => {
    await db.notes.bulkPut(notes)
    await db.importMetadata.put({ id: 'cards', importedAt: new Date().toISOString(), count: notes.length, sourceVersion: notes[0]?.source_version ?? '' })
  })
  return notes.length
}

export async function getEffectiveNotes(): Promise<Note[]> {
  const [notes, overrides] = await Promise.all([db.notes.toArray(), db.noteOverrides.toArray()])
  const byId = new Map(overrides.map(item => [item.noteId, item.fields]))
  return notes.map(note => ({ ...note, ...byId.get(note.card_id) }))
}

export async function saveNoteEdits(noteId: string, content: EditableNoteContent): Promise<void> {
  await db.transaction('rw', db.notes, db.noteOverrides, async () => {
    const base = await db.notes.get(noteId)
    if (!base) throw new Error('元のカードが見つかりません')
    const fields: Partial<EditableNoteContent> = {}
    for (const key of editableNoteFields) {
      const value = content[key].trim()
      if ((key === 'ja' || key === 'en') && !value) throw new Error('日本語と英語は空欄にできません')
      if (value !== base[key]) fields[key] = value
    }
    if (Object.keys(fields).length) await db.noteOverrides.put({ noteId, fields, updatedAt: new Date().toISOString() })
    else await db.noteOverrides.delete(noteId)
  })
}

export async function resetNoteEdits(noteId: string): Promise<void> {
  await db.noteOverrides.delete(noteId)
}

export async function loadSettings(): Promise<Settings> {
  return (await db.settings.get('main')) ?? defaultSettings
}

export type Candidate = { note: Note; direction: Direction; review?: ReviewCard; isNew: boolean }
export type TodayPlan = { rollover: Date; nextStep?: Date; candidate: Candidate | null; due: number; newAvailable: number; studied: number; newStudied: number; totalLimit: number; newLimit: number; complete: boolean }

export async function getTodayPlan(now = new Date(), avoidCardId?: string): Promise<TodayPlan> {
  const [settings, notes, cards, logs, suspended] = await Promise.all([loadSettings(), getEffectiveNotes(), db.reviewCards.toArray(), db.reviewLogs.toArray(), db.suspendedNotes.toArray()])
  const start = studyStart(now)
  const tomorrow = studyStart(now, 1)
  const todayLogs = logs.filter(log => {
    const time = new Date(log.reviewedAt)
    return time >= start && time < tomorrow
  })
  const studied = new Set(todayLogs.map(log => log.cardId)).size
  const newStudied = todayLogs.filter(log => log.previousDue === null).length
  const suspendedIds = new Set(suspended.map(item => item.noteId))
  // Availability is a read-only view: retain every note, FSRS state and log so
  // a later illustration release resumes the existing schedule for this ID.
  const active = notes.filter(note => note.active !== '0' && !suspendedIds.has(note.card_id) && illustrationPath(note) !== null && scenarioFor(note) !== null)
  const byId = new Map(active.map(note => [note.card_id, note]))
  // The new situation cue continues the original productive-recall track.
  // Keep reverse-direction records/settings intact, without merging or resetting.
  const directions: Direction[] = ['ja_to_en']
  const latestLog = new Map<string, ReviewLog>()
  for (const log of logs) latestLog.set(log.cardId, log)
  const cardById = new Map(cards.map(card => [card.cardId, card]))
  for (const [cardId, latest] of latestLog) {
    if (!cardById.has(cardId)) {
      const history = logs.filter(log => log.cardId === cardId)
      const fsrsCard = replayLogs(history)
      if (fsrsCard) cardById.set(cardId, { cardId, noteId: latest.noteId, direction: latest.direction, fsrsCard })
    }
  }
  const eligible = [...cardById.values()].filter(card => directions.includes(card.direction) && byId.has(card.noteId))
  const dueAt = (card: ReviewCard) => validDate(latestLog.get(card.cardId)?.nextDue) ?? validDate(card.fsrsCard.due) ?? new Date(0)
  const scheduled = eligible.map(card => ({
    card, due: availableAt(card.fsrsCard, dueAt(card)),
    step: inSteps(card.fsrsCard) && !!card.fsrsCard.last_review && new Date(card.fsrsCard.last_review) >= start,
  }))
  const steps = scheduled.filter(item => item.step && item.due < tomorrow)
    .sort((a, b) => +a.due - +b.due)
  const dueCards = scheduled.filter(item => !item.step)
    .filter(item => item.due <= now)
    .map(item => ({ ...item, rank: learningRank(byId.get(item.card.noteId)!) }))
    .sort((a, b) => a.rank - b.rank || (settings.shuffleSeed
      ? orderHash(settings.shuffleSeed, a.card.cardId) - orderHash(settings.shuffleSeed, b.card.cardId)
      : +a.due - +b.due))
  const cardIds = new Set([...cardById.keys(), ...latestLog.keys()])
  const unseen: Candidate[] = active.flatMap(note => directions.filter(direction => !cardIds.has(cardKey(note.card_id, direction))).map(direction => ({ note, direction, isNew: true })))
  unseen.sort((a, b) => {
    const rank = newLearningRank(a.note) - newLearningRank(b.note)
    if (rank) return rank
    if (settings.shuffleSeed) {
      return orderHash(settings.shuffleSeed, cardKey(a.note.card_id, a.direction)) - orderHash(settings.shuffleSeed, cardKey(b.note.card_id, b.direction))
    }
    return topLearningOrder(a.note.card_id) - topLearningOrder(b.note.card_id) || Number(a.note.source_no) - Number(b.note.source_no)
  })
  const chooseDirection = <T extends ReviewCard | Candidate>(items: T[]): T | undefined => {
    const available = items.filter(item => !avoidCardId || ('cardId' in item ? item.cardId : cardKey(item.note.card_id, item.direction)) !== avoidCardId)
    const choices = available.length ? available : items
    if (settings.mode !== 'mixed') return choices[0]
    const jaToday = todayLogs.filter(log => log.direction === 'ja_to_en').length
    const desiredJa = (studied + 1) * settings.jaRatio / 100
    const target: Direction = jaToday < desiredJa ? 'ja_to_en' : 'en_to_ja'
    return choices.find(item => item.direction === target) ?? choices[0]
  }
  const due = dueCards.length + steps.filter(item => item.due <= now).length
  const newAvailable = unseen.length
  let candidate: Candidate | null = null
  const asReview = (review: ReviewCard): Candidate => ({
    note: byId.get(review.noteId)!, direction: review.direction, review, isNew: false,
  })
  const firstStep = steps.find(item => item.due <= now && item.card.cardId !== avoidCardId) ?? steps[0]
  if (firstStep && firstStep.due <= now) candidate = asReview(firstStep.card)
  else if (studied < settings.totalLimit) {
    const review = chooseDirection(dueCards
      .filter(item => !avoidCardId || item.rank === dueCards[0].rank)
      .map(item => item.card))
    if (review) candidate = asReview(review)
    else if (newStudied < settings.newLimit && unseen.length) {
      const rank = newLearningRank(unseen[0].note)
      // Skipping the current card during shuffle must stay within its priority tier.
      candidate = chooseDirection(avoidCardId ? unseen.filter(item => newLearningRank(item.note) === rank) : unseen) ?? null
    }
  }
  // Learn ahead only when no ordinary review or new card is available.
  if (!candidate && firstStep && +firstStep.due - +now <= 20 * 60000) candidate = asReview(firstStep.card)
  return { rollover: tomorrow, nextStep: steps.find(item => item.due > now)?.due, candidate, due, newAvailable, studied, newStudied, totalLimit: settings.totalLimit, newLimit: settings.newLimit, complete: !candidate }
}

export async function rateCard(candidate: Candidate, rating: ReviewRating, responseTimeMs: number, now = new Date()): Promise<Date> {
  return db.transaction('rw', db.reviewCards, db.reviewLogs, async () => {
    const cardId = cardKey(candidate.note.card_id, candidate.direction)
    const saved = await db.reviewCards.get(cardId)
    const history = await db.reviewLogs.where('cardId').equals(cardId).toArray()
    const prior = history.length && reviewNeedsRepair(saved, history)
      ? { cardId, noteId: candidate.note.card_id, direction: candidate.direction, fsrsCard: replayLogs(history)! }
      : saved
    const next = nextReview(prior?.fsrsCard ?? createEmptyCard<Card>(now), now, rating)
    await db.reviewCards.put({ cardId, noteId: candidate.note.card_id, direction: candidate.direction, fsrsCard: next })
    await db.reviewLogs.add({ cardId, noteId: candidate.note.card_id, direction: candidate.direction, reviewedAt: now.toISOString(), rating, responseTimeMs, previousDue: prior ? new Date(prior.fsrsCard.due).toISOString() : null, nextDue: next.due.toISOString(), elapsedStudyDays: next.elapsed_days, scheduleProfile: 'speaking-v1' })
    return next.due
  })
}

type Backup = { format: 'english-flashcards'; version: 1 | 2 | 3; exportedAt: string; notes: Note[]; reviewCards: ReviewCard[]; reviewLogs: ReviewLog[]; settings: Settings[]; importMetadata: ImportMetadata[]; suspendedNotes?: SuspendedNote[]; noteOverrides?: NoteOverride[] }

export async function createBackup(): Promise<Backup> {
  const [notes, reviewCards, reviewLogs, settings, importMetadata, suspendedNotes, noteOverrides] = await Promise.all([db.notes.toArray(), db.reviewCards.toArray(), db.reviewLogs.toArray(), db.settings.toArray(), db.importMetadata.toArray(), db.suspendedNotes.toArray(), db.noteOverrides.toArray()])
  return { format: 'english-flashcards', version: 3, exportedAt: new Date().toISOString(), notes, reviewCards, reviewLogs, settings, importMetadata, suspendedNotes, noteOverrides }
}

export async function restoreBackup(value: unknown): Promise<void> {
  const data = value as Backup
  if (data?.format !== 'english-flashcards' || ![1, 2, 3].includes(data.version) || ![data.notes, data.reviewCards, data.reviewLogs, data.settings, data.importMetadata].every(Array.isArray) || (data.version >= 2 && !Array.isArray(data.suspendedNotes)) || (data.version === 3 && !Array.isArray(data.noteOverrides))) throw new Error('対応していないバックアップです')
  if (data.notes.some(note => !note.card_id || !note.ja || !note.en) || data.reviewCards.some(card => !card.cardId || !card.noteId || !card.fsrsCard?.due) || data.reviewLogs.some(log => !log.cardId || !log.reviewedAt || (log.elapsedStudyDays !== undefined && (!Number.isSafeInteger(log.elapsedStudyDays) || log.elapsedStudyDays < 0 || log.elapsedStudyDays > 1000000))) || data.suspendedNotes?.some(item => !item.noteId)) throw new Error('バックアップの内容が不正です')
  if (data.noteOverrides?.some(item => !item?.noteId || !item.fields || Object.entries(item.fields).some(([key, fieldValue]) => !editableNoteFields.includes(key as typeof editableNoteFields[number]) || typeof fieldValue !== 'string' || ((key === 'ja' || key === 'en') && !fieldValue.trim())))) throw new Error('編集データが不正です')
  const restoredCards = data.reviewCards.map(card => {
    const due = validDate(card.fsrsCard.due)
    const lastReview = validDate(card.fsrsCard.last_review)
    if (!due || (card.fsrsCard.last_review && !lastReview)) throw new Error('復習日時が不正です')
    return { ...card, fsrsCard: { ...card.fsrsCard, due, last_review: lastReview ?? undefined } }
  })
  await db.transaction('rw', [db.notes, db.noteOverrides, db.reviewCards, db.reviewLogs, db.settings, db.importMetadata, db.suspendedNotes], async () => {
    await Promise.all([db.notes.clear(), db.noteOverrides.clear(), db.reviewCards.clear(), db.reviewLogs.clear(), db.settings.clear(), db.importMetadata.clear(), db.suspendedNotes.clear()])
    await db.notes.bulkAdd(data.notes)
    if (data.noteOverrides?.length) await db.noteOverrides.bulkAdd(data.noteOverrides)
    await db.reviewCards.bulkAdd(restoredCards)
    await db.reviewLogs.bulkAdd(data.reviewLogs)
    await db.settings.bulkAdd(data.settings)
    await db.importMetadata.bulkAdd(data.importMetadata)
    if (data.suspendedNotes?.length) await db.suspendedNotes.bulkAdd(data.suspendedNotes)
  })
  await reconcileReviewCards()
}
