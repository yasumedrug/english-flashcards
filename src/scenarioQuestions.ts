import questions from './scenarioQuestions.json' with { type: 'json' }
import type { ScenarioSource } from './scenarios.ts'

type ReviewedQuestion = Pick<ScenarioSource, 'ja' | 'en' | 'usage' | 'prompt' | 'form'> & { question: string }
const reviewedQuestions = questions as Record<string, ReviewedQuestion>

const formQuestions: Record<string, string> = {
  'Noun': 'What English noun names the main thing, idea or state described?',
  'Noun phrase': 'What noun phrase names the thing, idea or state described?',
  'Noun phrase · Idiom': 'What idiomatic noun phrase describes the situation?',
  'Noun phrase pattern': 'What noun phrase pattern expresses the intended meaning?',
  'Noun phrase · Time expression': 'What time expression identifies the period described?',
  'Proper noun · Title': 'What is the English title or name?',
  'Verb': 'What verb describes the main action or state?',
  'Verb phrase': 'What verb phrase expresses the main action or state?',
  'Verb phrase · Idiom': 'What idiomatic verb phrase expresses the intended action or meaning?',
  'Verb pattern': 'What verb pattern expresses this intention or action?',
  'Phrasal verb': 'What phrasal verb expresses the main action or change?',
  'Phrasal verb pattern': 'What phrasal verb pattern expresses the action?',
  'Adjective': 'What adjective describes the main quality or feeling?',
  'Adjective phrase': 'What adjective phrase describes the quality or state?',
  'Adjective phrase · Idiom': 'What idiomatic phrase describes the quality or state?',
  'Adjective phrase pattern': 'What adjective pattern expresses the state or attitude?',
  'Adjective · Past participle': 'What adjective describes the resulting state?',
  'Adjective / Noun': 'What word identifies the position or relationship described?',
  'Adverb': 'What adverb expresses the manner, degree, frequency or attitude described?',
  'Adverbial phrase': 'What phrase describes how, when or to what extent this happens?',
  'Adverbial phrase · Idiom': 'What idiomatic phrase describes the circumstances?',
  'Adverbial phrase · Response': 'What short phrase would you reply with?',
  'Adverb · Response': 'What short reaction would you say, with the appropriate tone?',
  'Sentence': 'What would you actually say in English in this situation?',
  'Sentence · Idiom': 'What idiomatic sentence would you say in this situation?',
  'Sentence · Imperative': 'What would you tell the other person to do?',
  'Sentence pattern': 'What sentence pattern would you use to express this meaning?',
  'Sentence opener': 'How would you begin your remark in this situation?',
  'Sentence closer': 'How would you end your remark or conversation?',
  'Question pattern': 'How would you ask this question in English?',
  'Phrase · Response': 'What short response would you give?',
  'Exclamation': 'What short reaction would you say aloud?',
  'Interjection · Idiom': 'What idiomatic reaction would you say aloud?',
  'Discourse marker': 'What expression connects this point to what you say next?',
  'Discourse marker · Idiom': 'What idiomatic expression introduces your next point?',
  'Preposition': 'What preposition expresses the relationship described?',
  'Prepositional phrase': 'What prepositional expression conveys the relationship described?',
  'Conjunction': 'What linking word connects the two ideas in the situation?',
  'Conjunction phrase': 'What linking phrase connects the two ideas?',
  'Conditional clause': 'What clause expresses the condition for the action?',
  'Clause': 'What clause expresses the condition or circumstance described?',
  'Adverbial clause': 'What clause expresses the circumstances of the action?',
  'Infinitival clause': 'What infinitive expression conveys the intended meaning?',
  'Noun clause': 'What clause names the idea being referred to?',
  'Noun clauses': 'What clauses express the two ideas being contrasted?',
  'Noun clause pattern': 'What clause pattern expresses the idea being referred to?',
  'Pronoun': 'What pronoun would you use to refer to the person or thing?',
  'Quantity phrase': 'What quantity phrase expresses the amount described?',
  'Comparative phrase': 'What comparison phrase expresses the difference described?',
  'Modal phrase': 'What modal expression conveys the likelihood or attitude described?',
  'Modal verb pattern': 'What modal verb pattern expresses the intended time and attitude?',
  'Suffix': 'What ending would you add to a word to convey this meaning?',
  'Prefix': 'What beginning would you add to a word to convey this meaning?',
}

const normalize = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'").trim()

function includesAnswer(question: string, answer: string): boolean {
  const target = normalize(answer).replace(/[.!?]+$/, '')
  if (!/^[a-z][a-z '-]*[a-z]$/.test(target) || target.length < 4) return false
  return (' ' + normalize(question).replace(/[^a-z' -]/g, ' ') + ' ').includes(' ' + target + ' ')
}

export function scenarioQuestion(cardId: string, scenario: ScenarioSource): string {
  const reviewed = Object.hasOwn(reviewedQuestions, cardId) ? reviewedQuestions[cardId] : undefined
  if (reviewed && reviewed.ja === scenario.ja && reviewed.en === scenario.en &&
      reviewed.usage === scenario.usage && reviewed.prompt === scenario.prompt && reviewed.form === scenario.form &&
      !includesAnswer(reviewed.question, scenario.en)) return reviewed.question

  const question = Object.hasOwn(formQuestions, scenario.form) ? formQuestions[scenario.form] : ''
  if (question && !includesAnswer(question, scenario.en)) return question
  return 'Which English expression fits?'
}
