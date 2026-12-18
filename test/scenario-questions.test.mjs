import assert from 'node:assert/strict'
import test from 'node:test'
import { scenarioSources } from '../src/scenarios.ts'
import { scenarioQuestion } from '../src/scenarioQuestions.ts'
import questions from '../src/scenarioQuestions.json' with { type: 'json' }
import { learningRank } from '../src/learningPriorities.ts'

test('every card has an English question defining the requested answer', () => {
  for (const [id, scenario] of Object.entries(scenarioSources)) {
    const question = scenarioQuestion(id, scenario)
    assert.match(question, /^(What|Which|How) .+\?$/)
    assert.doesNotMatch(question, /[\u3040-\u30ff\u3400-\u9fff]/u)
  }
})

test('reviewed questions target a specific meaning and fall back after a context change', () => {
  const scenario = scenarioSources.expr_0321
  assert.equal(scenarioQuestion('expr_0321', scenario),
    'What verb phrase describes becoming comfortable with a new situation?')
  assert.equal(scenarioQuestion('expr_0321', { ...scenario, prompt: 'The noise gradually becomes less distracting.' }),
    'What verb phrase expresses the main action or state?')
  assert.equal(scenarioQuestion('unknown', { ...scenario, form: 'Noun' }),
    'What English noun names the main thing, idea or state described?')
  assert.equal(scenarioQuestion('unknown', { ...scenario, en: 'main action' }),
    'Which English expression fits?')
})

test('every P1 card has a specific question matching its current scenario', () => {
  for (const [id, scenario] of Object.entries(scenarioSources)) {
    if (learningRank({ card_id: id, ...scenario }) !== 1) continue
    const entry = questions[id]
    assert.ok(entry, `${id} needs a specific question`)
    for (const field of ['ja', 'en', 'usage', 'prompt', 'form']) {
      assert.equal(entry[field], scenario[field], `${id} changed ${field}`)
    }
    assert.equal(scenarioQuestion(id, scenario), entry.question, `${id} must show its specific question`)
  }
})
