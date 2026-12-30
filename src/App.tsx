import { availableAt, maxReviewDays, nextReview, studyDaysBetween, studyStart, targetRetention } from './studyClock'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createEmptyCard, Rating, type Card } from 'ts-fsrs'
import { cardKey, createBackup, dateKey, db, defaultSettings, getEffectiveNotes, getTodayPlan, importTsv, loadSettings, rateCard, reconcileReviewCards, resetNoteEdits, restoreBackup, saveNoteEdits, type EditableNoteContent, type Mode, type Note, type ReviewCard, type ReviewLog, type ReviewRating, type Settings, type TodayPlan } from './data'
import EditNoteDialog from './EditNoteDialog'
import Icon from './Icons'
import { partOfSpeech } from './partOfSpeech'
import { scenarioFor, registerLabels } from './scenarios'
import { scenarioQuestion } from './scenarioQuestions'
import CardIllustration from './CardIllustration'
import Collocations from './Collocations'
import StudyHistory from './StudyHistory'
import { illustrationPath } from './illustrations'

type Page = 'today' | 'study' | 'browse' | 'settings'
const ratings: { value: ReviewRating; label: string; className: string }[] = [
  { value: Rating.Again, label: 'もう一度', className: 'again' },
  { value: Rating.Hard, label: '難しい', className: 'hard' },
  { value: Rating.Good, label: '普通', className: 'good' },
  { value: Rating.Easy, label: '簡単', className: 'easy' }
]
const directionOptions: { id: Mode; label: string }[] = [
  { id: 'ja_to_en', label: '状況 → 英語（旧 日 → 英）' },
  { id: 'en_to_ja', label: '旧 英 → 日' },
  { id: 'mixed', label: '混合' }
]

function nextLabel(date: Date) {
  const days = studyDaysBetween(new Date(), date)
  if (days > 0) return days === 1 ? '次: 明日' : `次: ${days}日後`
  const minutes = Math.max(1, Math.round((+date - Date.now()) / 60000))
  if (minutes < 60) return `次: ${minutes}分後`
  if (minutes < 1440) return `次: ${Math.round(minutes / 60)}時間後`
  return `次: ${date.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })}`
}
const fullDate = (date: Date | string) => new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(date))

export default function App() {
  const [page, setPage] = useState<Page>('today')
  const [plan, setPlan] = useState<TodayPlan | null>(null)
  const [notes, setNotes] = useState<Note[]>([])
  const [reviewCards, setReviewCards] = useState<ReviewCard[]>([])
  const [suspendedIds, setSuspendedIds] = useState<Set<string>>(new Set())
  const [editedIds, setEditedIds] = useState<Set<string>>(new Set())
  const [settings, setSettings] = useState<Settings>(defaultSettings)
  const [reviewLogs, setReviewLogs] = useState<ReviewLog[]>([])
  const [streak, setStreak] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [showPendingIllustrations, setShowPendingIllustrations] = useState(false)
  const [scene, setScene] = useState('')
  const [tag, setTag] = useState('')
  const [browseNote, setBrowseNote] = useState<Note | null>(null)
  const [browseIndex, setBrowseIndex] = useState(0)
  const [editingNote, setEditingNote] = useState<Note | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const startRef = useRef(Date.now())

  async function refresh(avoidCardId?: string) {
    const [nextPlan, allNotes, savedSettings, logs, cards, suspended, overrides] = await Promise.all([getTodayPlan(new Date(), avoidCardId), getEffectiveNotes(), loadSettings(), db.reviewLogs.toArray(), db.reviewCards.toArray(), db.suspendedNotes.toArray(), db.noteOverrides.toArray()])
    setPlan(nextPlan)
    setNotes(allNotes)
    setReviewCards(cards)
    setSuspendedIds(new Set(suspended.map(item => item.noteId)))
    setEditedIds(new Set(overrides.map(item => item.noteId)))
    setSettings(savedSettings)
    const days = new Set(logs.map(log => dateKey(studyStart(new Date(log.reviewedAt)))))
    const cursor = studyStart(new Date())
    if (!days.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1)
    let streak = 0
    while (days.has(dateKey(cursor))) { streak++; cursor.setDate(cursor.getDate() - 1) }
    setReviewLogs(logs)
    setStreak(streak)
    return nextPlan
  }

  useEffect(() => {
    let alive = true
    async function start() {
      try {
        await importTsv()
      } catch (error) {
        if (alive) setMessage(`データ更新に失敗しました。保存済みのカードを使います。${error instanceof Error ? ` ${error.message}` : ''}`)
      }
      await reconcileReviewCards()
      if (alive) await refresh()
    }
    start().catch(error => setMessage(error instanceof Error ? error.message : 'データを開けません'))
    return () => { alive = false }
  }, [])

  // Refresh on rollover or when returning to a waiting queue. Never swap
  // a question while the learner is answering it.
  useEffect(() => {
    if (!plan || busy || editingNote || (page !== 'today' && (page !== 'study' || plan.candidate))) return
    const wake = plan.nextStep && plan.complete
      ? new Date(+plan.nextStep - 20 * 60000)
      : plan.nextStep ?? plan.rollover
    const update = () => {
      if (!document.hidden && Date.now() >= +wake) {
        void refresh().catch(() => setMessage('学習予定を更新できませんでした'))
      }
    }
    const timer = window.setTimeout(update, Math.max(0, +wake - Date.now()) + 50)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [plan, page, busy, editingNote])

  const candidate = plan?.candidate ?? null
  const doneTitle = plan?.nextStep ? '次の反復を待っています' : '今日の分は終了です'
  const doneText = plan?.nextStep ? `次回予定 ${fullDate(plan.nextStep)}` : plan?.due
    ? `今日の上限に達しました。残りの復習 ${plan.due}枚は翌日以降に出題します。`
    : 'お疲れさまでした。また明日、少しずつ続けましょう。'
  const scenario = candidate ? scenarioFor(candidate.note) : null
  const [previewDay, setPreviewDay] = useState(0)
  useEffect(() => {
    if (!revealed || page !== 'study') return
    const rollover = +studyStart(new Date(), 1)
    const update = () => setPreviewDay(Date.now())
    const timer = window.setTimeout(update, rollover - Date.now() + 50)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [revealed, page, previewDay])
  const preview = useMemo(() => {
    if (!candidate || !revealed) return null
    const now = new Date()
    const card = candidate.review?.fsrsCard ?? createEmptyCard<Card>(now)
    return Object.fromEntries(ratings.map(item => [item.value, nextReview(card, now, item.value).due])) as Record<Rating, Date>
  }, [candidate, revealed, previewDay])

  async function answer(rating: ReviewRating) {
    if (!candidate || busy) return
    setBusy(true)
    try {
      const nextDue = await rateCard(candidate, rating, Date.now() - startRef.current)
      setRevealed(false)
      await refresh()
      startRef.current = Date.now()
      setMessage(`学習記録を保存しました。次回予定: ${fullDate(nextDue)}`)
    } catch (error) { setMessage(error instanceof Error ? error.message : '保存に失敗しました') }
    finally { setBusy(false) }
  }

  async function saveSettings(next: Settings) {
    const clean = { ...next, newLimit: Math.max(0, Math.min(100, Number(next.newLimit) || 0)), totalLimit: Math.max(1, Math.min(500, Number(next.totalLimit) || 1)), jaRatio: Math.max(0, Math.min(100, Number(next.jaRatio) || 0)) }
    setSettings(clean)
    await db.settings.put(clean)
    await refresh()
  }

  async function shuffleStudy() {
    if (!candidate || busy) return
    setBusy(true)
    try {
      const next = { ...settings, shuffleSeed: Date.now() }
      await db.settings.put(next)
      setSettings(next)
      const nextPlan = await refresh(cardKey(candidate.note.card_id, candidate.direction))
      setRevealed(false)
      startRef.current = Date.now()
      if (nextPlan.candidate && cardKey(nextPlan.candidate.note.card_id, nextPlan.candidate.direction) === cardKey(candidate.note.card_id, candidate.direction)) {
        setMessage(candidate.isNew ? '同じ優先度で選べる新規カードはこの1枚です。' : '同じ優先度で選べる復習カードはこの1枚です。')
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'シャッフルに失敗しました') }
    finally { setBusy(false) }
  }

  async function suspendNote(noteId: string) {
    if (busy) return
    setBusy(true)
    try {
      await db.suspendedNotes.put({ noteId, suspendedAt: new Date().toISOString() })
      await refresh()
      setRevealed(false)
      startRef.current = Date.now()
      setMessage('この表現を学習から外しました。「探す」から再表示できます。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '非表示にできませんでした') }
    finally { setBusy(false) }
  }

  async function suspendCurrent() {
    if (candidate) await suspendNote(candidate.note.card_id)
  }

  async function resumeNote(noteId: string) {
    try {
      await db.suspendedNotes.delete(noteId)
      await refresh()
      setMessage('この表現を学習に戻しました。復習履歴は保持されています。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '再表示に失敗しました') }
  }

  function openEditor() {
    if (!candidate || busy) return
    setEditingNote(candidate.note)
    setRevealed(true)
    startRef.current = Date.now()
  }

  function closeEditor() {
    setEditingNote(null)
    startRef.current = Date.now()
  }

  async function saveEditor(content: EditableNoteContent) {
    if (!editingNote || busy) return
    setBusy(true)
    try {
      await saveNoteEdits(editingNote.card_id, content)
      await refresh()
      setRevealed(false)
      closeEditor()
      setMessage('カードの文言を保存しました。学習履歴はそのままです。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '文言を保存できませんでした') }
    finally { setBusy(false) }
  }

  async function resetEditor() {
    if (!editingNote || busy || !window.confirm('このカードの編集内容をすべて消して、元の文言に戻しますか？')) return
    setBusy(true)
    try {
      await resetNoteEdits(editingNote.card_id)
      await refresh()
      setRevealed(false)
      closeEditor()
      setMessage('元の文言に戻しました。学習履歴はそのままです。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '元に戻せませんでした') }
    finally { setBusy(false) }
  }

  async function reload() {
    setBusy(true)
    try { const count = await importTsv(); await refresh(); setMessage(`${count}件のカードを更新しました。自分で編集した文言と学習履歴は保持しています。`) }
    catch (error) { setMessage(error instanceof Error ? error.message : '更新に失敗しました') }
    finally { setBusy(false) }
  }

  async function exportBackup() {
    try {
      const data = await createBackup()
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const a = document.createElement('a'); a.href = url; a.download = `english-cards-${dateKey(new Date())}.json`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) { setMessage(error instanceof Error ? error.message : '書き出しに失敗しました') }
  }

  async function onRestore(file: File | undefined) {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      if (!window.confirm('現在の学習データをバックアップの内容に置き換えます。続けますか？')) return
      await restoreBackup(data)
      await refresh()
      setMessage('バックアップを復元しました')
    } catch (error) { setMessage(error instanceof Error ? error.message : '復元に失敗しました') }
    if (fileRef.current) fileRef.current.value = ''
  }

  function speak(text: string) {
    if (!('speechSynthesis' in window)) { setMessage('このブラウザでは読み上げを利用できません'); return }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'en-US'; utterance.rate = 0.85
    window.speechSynthesis.speak(utterance)
  }

  const activeNotes = notes.filter(n => n.active !== '0')
  const illustratedNotes = activeNotes.filter(n => illustrationPath(n) !== null && scenarioFor(n) !== null)
  const libraryNotes = showPendingIllustrations ? activeNotes : illustratedNotes
  const scenes = [...new Set(libraryNotes.map(n => n.scene).filter(Boolean))].sort()
  const tags = [...new Set(libraryNotes.map(n => n.tag).filter(Boolean))].sort()
  const found = libraryNotes.filter(n => (!scene || n.scene === scene) && (!tag || n.tag === tag) && (!query || `${n.card_id} ${n.ja} ${n.en} ${n.usage} ${n.example_en}`.toLowerCase().includes(query.toLowerCase()))).slice(0, 100)
  const progress = plan ? Math.min(100, Math.round(plan.studied / plan.totalLimit * 100)) : 0

  return <div className="app">
    <header><div className="brand"><img className="brand-mark" src={`${import.meta.env.BASE_URL}icon.svg`} alt="" /><span>English Cards</span></div><span className="date">{new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date())}</span></header>
    <main>
      {message && <div className="notice" role="status"><span>{message}</span><button aria-label="閉じる" onClick={() => setMessage('')}><Icon name="close" /></button></div>}
      {page === 'today' && <section className="page">
        <p className="eyebrow">TODAY'S PRACTICE</p><h1>今日の学習</h1><p className="intro">少しずつ、確実に覚えていきましょう。</p>
        <div className="hero-card"><div className="hero-top"><div><span className="label">今日の進捗</span><strong>{plan?.studied ?? 0}<small> / {plan?.totalLimit ?? 40}</small></strong></div><span className="percent">{progress}%</span></div><div className="progress-track"><div style={{ width: `${progress}%` }} /></div><div className="hero-bottom"><span>復習待ち <b>{plan?.due ?? 0}</b></span><span>新規枠 <b>{Math.max(0, (plan?.newLimit ?? 8) - (plan?.newStudied ?? 0))}</b></span></div></div>
        <div className="stat-grid"><div><span>今日の学習</span><strong>{plan?.studied ?? 0}</strong><small>枚</small></div><div><span>連続学習</span><strong>{streak}</strong><small>日</small></div><div><span>累計レビュー</span><strong>{reviewLogs.length}</strong><small>回</small></div></div>
        {plan?.complete ? <div className="done"><span className="done-icon"><Icon name="check" /></span><h2>{doneTitle}</h2><p>{doneText}</p></div> : <button className="primary start" onClick={() => { setRevealed(false); startRef.current = Date.now(); setPage('study') }}>学習を始める <Icon name="forward" /></button>}
        <StudyHistory logs={reviewLogs} notes={notes} />
        <p className="hint">イラスト付きカード {illustratedNotes.length}件が学習対象です。オフラインでも学習できます。</p>
        <p className="hint">全{activeNotes.length}件のカードと学習記録を保存しています。イラスト待ちのカードも、追加後は続きから復習できます。</p>
      </section>}
      {page === 'study' && <section className="page study-page">
        <div className="study-heading"><button className="text-button" onClick={() => setPage('today')}><Icon name="back" />今日へ</button><span>{plan?.studied ?? 0} / {plan?.totalLimit ?? 40}</span></div>

        {!candidate || !scenario ? <div className="done"><span className="done-icon"><Icon name="check" /></span><h2>{doneTitle}</h2><p>{doneText}</p><button className="primary" onClick={() => setPage('today')}>今日の画面へ</button></div> : <>
          <div className="card-type"><span>{candidate.isNew ? 'NEW' : 'REVIEW'}</span><span>Situation → English</span><button className="edit-card-button" type="button" disabled={busy} onClick={openEditor}><Icon name="edit" />編集</button></div>
          <article className={`flashcard has-illustration scenario-card${revealed ? ' is-revealed' : ''}`}>
            <p className="scenario-form">{scenario.form}</p>
            <h2 className="scenario-prompt">{scenario.prompt}</h2>
            <p className="scenario-question">{scenarioQuestion(candidate.note.card_id, scenario)}</p>
            <CardIllustration key={candidate.note.card_id} note={candidate.note} />
            {revealed && <div className="answer"><span className="answer-label">ONE EXPRESSION TO PRACTISE</span><h3>{candidate.note.en}</h3><p className="answer-translation">{candidate.note.ja}</p><span className="usage-register">{registerLabels[scenario.register]}</span><p className="hint">別の自然な言い方もあります。このカードの表現を思い出せたかで評価してください。</p>
              <div className="context"><span>{candidate.note.scene}</span><span className="part-of-speech">品詞・種類: {partOfSpeech(candidate.note)}</span>{candidate.note.tag && <span>{candidate.note.tag}</span>}{editedIds.has(candidate.note.card_id) && <span className="edited-badge">編集済み</span>}</div>
              {candidate.note.ipa && <p className="ipa">{candidate.note.ipa}</p>}{candidate.note.usage && <div className="detail"><b>使い所</b><p>{candidate.note.usage}</p></div>}{candidate.note.nuance && <div className="detail"><b>使い分け</b><p>{candidate.note.nuance}</p></div>}
              <Collocations note={candidate.note} />
              {candidate.note.example_en && <div className="example"><b>EXAMPLE</b><p>{candidate.note.example_en}</p>{candidate.note.example_ipa && <small>{candidate.note.example_ipa}</small>}</div>}
              <p className="card-meta">ID: {candidate.note.card_id}{candidate.review ? ` · 復習 ${candidate.review.fsrsCard.reps}回` : ' · 未学習'}{candidate.review?.fsrsCard.last_review ? ` · 前回 ${fullDate(candidate.review.fsrsCard.last_review)}` : ''}</p>
              <button className="speak" onClick={() => speak(candidate.note.en)}><Icon name="volume" />英語を読み上げる</button>
            </div>}
          </article>
          {!revealed ? <button className="primary reveal" onClick={() => setRevealed(true)}>答えを見る</button> : <div className="rating-area"><p>思い出せましたか？</p><div className="rating-grid">{ratings.map(item => <button key={item.value} className={`rating ${item.className}`} disabled={busy} onClick={() => answer(item.value)}><b>{item.label}</b><small>{preview ? nextLabel(preview[item.value]) : ''}</small></button>)}</div></div>}
          <div className="study-actions"><button disabled={busy} onClick={shuffleStudy}><Icon name="shuffle" />順番をシャッフル</button><button disabled={busy} onClick={suspendCurrent}>今後表示しない</button></div>
        </>}
      </section>}
      {page === 'browse' && <section className="page">
        <p className="eyebrow">CARD LIBRARY</p><h1>カードを探す</h1><p className="intro">日本語・英語・カードIDから表現を見つけられます。</p>
        <input className="search" type="search" placeholder="日本語・英語・IDで検索" value={query} onChange={e => setQuery(e.target.value)} />
        <label className="pending-filter"><input type="checkbox" checked={showPendingIllustrations} onChange={e => { setShowPendingIllustrations(e.target.checked); setScene(''); setTag('') }} />準備待ちも表示（記録確認・編集用）</label>
        <div className="filters"><select aria-label="場面" value={scene} onChange={e => setScene(e.target.value)}><option value="">すべての場面</option>{scenes.map(s => <option key={s}>{s}</option>)}</select><select aria-label="タグ" value={tag} onChange={e => setTag(e.target.value)}><option value="">すべてのタグ</option>{tags.map(t => <option key={t}>{t}</option>)}</select></div>
        <p className="result-count">{found.length}件表示{found.length === 100 ? '（先頭100件）' : ''} · 非表示カードも検索できます。学習はイラストと状況文が揃ったカードのみです。</p>
        <div className="browse-list">{found.map(note => <button className="browse-item" key={note.card_id} onClick={() => { setBrowseNote(note); setBrowseIndex(found.indexOf(note)) }}><span><b>{note.en}{suspendedIds.has(note.card_id) && <em className="suspended-tag">非表示</em>}</b><small>{note.ja} · {note.card_id}</small></span><span>›</span></button>)}</div>
        {browseNote && <div className="modal-backdrop" onClick={() => setBrowseNote(null)}><div className="modal" role="dialog" aria-modal="true" aria-label="カード詳細" onClick={e => e.stopPropagation()}>
          <button className="modal-close" aria-label="カード詳細を閉じる" onClick={() => setBrowseNote(null)}><Icon name="close" /></button><span className="eyebrow">CARD DETAIL · {browseNote.card_id}</span><h2>{browseNote.en}</h2><p className="ipa">{browseNote.ipa}</p><h3>{browseNote.ja}</h3><p>{browseNote.usage}</p><p>{browseNote.nuance}</p>
          <Collocations note={browseNote} />
          <div className="example"><b>EXAMPLE</b><p>{browseNote.example_en}</p><small>{browseNote.example_ipa}</small></div>
          {(!illustrationPath(browseNote) || !scenarioFor(browseNote)) && <p className="hint">イラストまたは状況文の確認待ちのため学習対象外です。学習記録は保持しています。日本語・英語・使い所を編集した場合も、内容を確認するまで対象外になります。</p>}
          {scenarioFor(browseNote) && <p><span className="usage-register">{registerLabels[scenarioFor(browseNote)!.register]}</span></p>}
          <button className="secondary" disabled={busy} onClick={() => { setEditingNote(browseNote); setBrowseNote(null) }}><Icon name="edit" />カードを編集</button>
          <div className="review-status"><b>学習記録</b>{directionOptions.filter(option => option.id !== 'mixed').map(option => { const review = reviewCards.find(card => card.cardId === cardKey(browseNote.card_id, option.id as 'ja_to_en' | 'en_to_ja')); return <p key={option.id}>{option.label}: {review ? `${review.fsrsCard.reps}回 · 次回 ${fullDate(review.direction === 'ja_to_en' ? availableAt(review.fsrsCard, new Date(review.fsrsCard.due)) : review.fsrsCard.due)}` : '未学習'}</p> })}</div>
          <div className="modal-actions"><button onClick={() => speak(browseNote.en)}><Icon name="volume" />読み上げ</button><button onClick={() => { const next = found[(browseIndex + 1) % found.length]; setBrowseNote(next); setBrowseIndex((browseIndex + 1) % found.length) }}>次へ<Icon name="forward" /></button></div>
          <button className="secondary" disabled={busy} onClick={() => suspendedIds.has(browseNote.card_id) ? resumeNote(browseNote.card_id) : suspendNote(browseNote.card_id)}>{suspendedIds.has(browseNote.card_id) ? '学習に戻す' : '今後表示しない'}</button>
        </div></div>}
      </section>}
      {page === 'settings' && <section className="page"><p className="eyebrow">PREFERENCES & DATA</p><h1>設定とデータ</h1><p className="intro">自分のペースに合わせて調整できます。</p><div className="panel"><h2>学習ペース</h2><p className="panel-copy">会話練習向けの復習設定です。目標記憶保持率は{Math.round(targetRetention * 100)}%、復習間隔は最長{maxReviewDays}日です。</p><label className="field"><span>新規カード / 日</span><input type="number" min="0" max="100" inputMode="numeric" value={settings.newLimit} onChange={e => setSettings({ ...settings, newLimit: Number(e.target.value) })} onBlur={() => saveSettings(settings)} /></label><label className="field"><span>新規＋復習の上限 / 日</span><input type="number" min="1" max="500" inputMode="numeric" value={settings.totalLimit} onChange={e => setSettings({ ...settings, totalLimit: Number(e.target.value) })} onBlur={() => saveSettings(settings)} /></label><p className="field-help">朝4時に日付が切り替わります。同じカードの反復は上限に含みません。ほかの課題がなくなると、20分以内の反復を前倒しします。入力後、欄の外をタップすると保存されます。</p></div><div className="panel"><h2>学習形式</h2><p className="panel-copy">短い英語の状況文とイラストから、英語表現を思い出します。形式ラベルを表面に、使う場面の3分類を解答に表示します。</p><p className="panel-copy">従来の日本語→英語の復習予定を引き継いでいます。英語→日本語の記録も保存・バックアップされ、カード詳細で確認できます。</p><p className="panel-copy">分類は日常生活で使う／ややフォーマル／文書・プレゼン中心。「中心」は会話で使用できないという意味ではありません。</p></div><div className="panel"><h2>カードデータ</h2><p className="panel-copy">TSVを更新したら、ここから再読み込みしてください。自分で編集した文言と学習履歴は保持されます。</p><button className="secondary" disabled={busy} onClick={reload}>データを更新</button></div><div className="panel"><h2>バックアップ</h2><p className="panel-copy">機種変更やブラウザデータ消失に備えて、定期的に保存してください。文言の編集内容も含まれます。</p><button className="secondary" onClick={exportBackup}>JSONを書き出す</button><button className="secondary" onClick={() => fileRef.current?.click()}>JSONから復元</button><input ref={fileRef} className="sr-only" type="file" accept="application/json,.json" onChange={e => onRestore(e.target.files?.[0])} /></div></section>}
    </main>
    {editingNote && <EditNoteDialog note={editingNote} hasEdits={editedIds.has(editingNote.card_id)} busy={busy} onClose={closeEditor} onSave={saveEditor} onReset={resetEditor} />}
    <nav className="bottom-nav" aria-label="メインメニュー">{([{ id: 'today', icon: 'today', label: '今日' }, { id: 'study', icon: 'study', label: '学習' }, { id: 'browse', icon: 'browse', label: '探す' }, { id: 'settings', icon: 'settings', label: '設定' }] as const).map(item => <button key={item.id} className={page === item.id ? 'active' : ''} onClick={() => { setPage(item.id); setBrowseNote(null); if (item.id === 'study') { setRevealed(false); startRef.current = Date.now() } }}><span className="nav-icon"><Icon name={item.icon} /></span><small>{item.label}</small></button>)}</nav>
  </div>
}
