// The application answers: what application forms keep asking, as the operator answered it, for
// their AI client to read (MCP get_application_answers) before it fills in a form. The product fills
// in no form itself (direction N4), and no stage and no provider reads them. This module is the
// one list of topics and the one validation, shared by Settings (client) and the action (server).

import { Refusal } from '@/lib/refusal'

// What a client may do with an answer. A topic has exactly one, so nobody can loosen it by accident.
export const HANDLINGS = {
    use: 'Used as it is, without asking you again.',
    company: 'Used for the company it names.',
    confirm: "Shown to you as a draft, with the form's own words, every time.",
    adapt: 'Rewritten for each company, and shown to you before it is sent.',
} as const
export type Handling = keyof typeof HANDLINGS

// `many`: what tells several answers of one topic apart; without it a topic has one answer.
// `dated`: the answer usually stops being true on a day, so Settings asks for it.
interface Topic { label: string; handling: Handling; hint: string; many?: 'company' | 'question'; dated?: boolean }
export const TOPICS = {
    contact: { label: 'Name, phone and links', handling: 'use', hint: 'Legal and preferred name, phone, LinkedIn, GitHub, website.' },
    residence: { label: 'Where you live', handling: 'use', hint: 'City, state, country, ZIP code. The street address only if you want it filled in.' },
    work_status: { label: 'Visa and work authorization', handling: 'use', dated: true,
        hint: 'Your status, from when until when, whether it can be extended, and whether you need sponsorship now and later.' },
    citizenship: { label: 'Citizenship and export control', handling: 'use', hint: 'Your citizenship, and whether you are a U.S. person: a citizen, a permanent resident, a refugee or an asylee.' },
    demographics: { label: 'Gender, race, veteran and disability questions', handling: 'use', hint: 'For example: decline to answer all of them.' },
    relocation: { label: 'Relocation, office days and travel', handling: 'use', hint: 'Cities you would move to, the most days a week in an office, how much travel.' },
    current_job: { label: 'Current job and years of experience', handling: 'use', hint: 'Company, title, total years of full-time work.' },
    education: { label: 'School details', handling: 'use', hint: 'School, major, month and year of graduation, GPA.' },
    skills: { label: 'Skills', handling: 'use', hint: 'Each with its years, and whether you used it in production. Languages you speak too.' },
    certificates: { label: 'Certificates and licenses', handling: 'use', dated: true, hint: 'Also what you do not have, such as a FINRA registration.' },
    pay: { label: 'Expected pay', handling: 'use', hint: 'What to write in a form. It cuts no posting: the lowest pay you accept is in What you need.' },
    start_date: { label: 'Start date and notice period', handling: 'use', hint: 'A date, or how many weeks after an offer.' },
    heard_about: { label: 'How you heard about the job', handling: 'use', hint: 'For example: the company website.' },
    age: { label: '18 or older', handling: 'use', hint: 'Yes or no. Not your birth date.' },
    other: { label: 'Other questions', handling: 'use', many: 'question', hint: 'Anything else you always answer the same way.' },
    worked_at: { label: 'Worked there before', handling: 'company', many: 'company', hint: 'When, and as what. With no company: your answer for every company not listed.' },
    interviewed_at: { label: 'Interviewed there before', handling: 'company', many: 'company', hint: 'When, and for which job. Applications are already in Job Matchbook.' },
    known_at: { label: 'Relatives and friends who work there', handling: 'company', many: 'company', hint: 'Who, and how you know them.' },
    referred_at: { label: 'Referrals', handling: 'company', many: 'company', hint: 'Who refers you, and their email if they agreed.' },
    restrictions: { label: 'Agreements, outside work and own projects', handling: 'confirm', hint: 'Non-compete and non-solicitation agreements, side work, projects or inventions you want to keep.' },
    government: { label: 'Government roles, convictions, investigations and dismissals', handling: 'confirm', hint: 'Yours, and those of your family when the form asks.' },
    messages: { label: 'Recruiting messages and sharing your resume', handling: 'confirm', hint: 'For example: no text messages, no sharing with other companies.' },
    other_confirm: { label: 'Other questions to confirm', handling: 'confirm', many: 'question', hint: 'Anything else you want to see before it is sent.' },
    story: { label: 'Stories', handling: 'adapt', many: 'question', hint: 'A project you are proud of, a hard problem, why you are looking. Three to five are enough.' },
} as const satisfies Record<string, Topic>
export type TopicId = keyof typeof TOPICS
export const TOPIC_IDS = Object.keys(TOPICS) as [TopicId, ...TopicId[]]
export const topicOf = (id: TopicId): Topic => TOPICS[id]

export const MAX_ANSWERS = 150
export const MAX_ANSWER_CHARS = 2000
export const MAX_NAME_CHARS = 200

// `name`: the company or the question, by the topic's `many`; '' is a company topic's answer for
// every company not named. `valid_until`: the last day it is true, or null.
export interface AnswerInput { topic: TopicId; name: string; answer: string; valid_until: string | null }
// As given: without `valid_until`, the stored day stays.
export type GivenAnswer = Omit<AnswerInput, 'valid_until'> & { valid_until?: string | null }
export interface StoredAnswer extends AnswerInput { id: number; actor: string; updated_at: string }

export const answerKey = (a: { topic: string; name: string }) => `${a.topic}/${a.name.trim().toLowerCase()}`
export const isExpired = (a: { valid_until: string | null }, today: string) => a.valid_until !== null && a.valid_until < today
export const answerTitle = (a: { topic: TopicId; name: string }) => {
    const { label, many } = topicOf(a.topic)
    return a.name ? `${label}: ${a.name}` : many === 'company' ? `${label}: every other company` : label
}

const realDay = (day: string) => {
    const at = new Date(`${day}T00:00:00Z`)
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day
}

// One answer as it is stored: trimmed. An empty answer takes the stored one away.
export function checkedAnswer(input: unknown): GivenAnswer {
    const { topic, name = '', answer, valid_until } = (input ?? {}) as Record<string, unknown>
    if (typeof topic !== 'string' || !Object.hasOwn(TOPICS, topic)) throw new Refusal(`topic must be one of: ${TOPIC_IDS.join(', ')}`)
    const { many, label } = topicOf(topic as TopicId)
    if (typeof name !== 'string' || typeof answer !== 'string') throw new Refusal(`${label}: name and answer must be text`)
    const row = { topic: topic as TopicId, name: name.trim().replace(/\s+/g, ' '), answer: answer.trim(), valid_until: valid_until === undefined ? undefined : valid_until || null }
    if (row.name && !many) throw new Refusal(`${label} has one answer, so it takes no name`)
    if (!row.name && many === 'question') throw new Refusal(`${label}: say which question it answers`)
    if (row.name.length > MAX_NAME_CHARS) throw new Refusal(`${label}: the ${many} is over ${MAX_NAME_CHARS} characters`)
    if (row.answer.length > MAX_ANSWER_CHARS) throw new Refusal(`${label}: the answer is over ${MAX_ANSWER_CHARS} characters`)
    if (row.valid_until && (typeof row.valid_until !== 'string' || !realDay(row.valid_until))) {
        throw new Refusal(`${label}: "valid until" must be a date, YYYY-MM-DD`)
    }
    // Stored in plain text and read by every read and write client: nothing that opens an identity.
    const all = `${row.name} ${row.answer}`
    if (/\b\d{3}[- ]\d{2}[- ]\d{4}\b/.test(all) || /\bssn\b|social security/i.test(all) && /\b\d{9}\b/.test(all)) throw new Refusal(`${label}: a Social Security number is not stored here`)
    return row as GivenAnswer
}
