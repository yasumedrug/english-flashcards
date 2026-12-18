import assert from 'node:assert/strict'
import test from 'node:test'
import { scenarioSources } from '../src/scenarios.ts'
import { scenarioQuestion } from '../src/scenarioQuestions.ts'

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
