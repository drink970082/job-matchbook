import { answerKey, answerTitle, checkedAnswer, isExpired, MAX_ANSWER_CHARS, TOPIC_IDS, topicOf } from '@/lib/application-answers'

const ok = { topic: 'pay', answer: ' USD 100k or more ' }

test('an answer is stored trimmed, with no name and no end unless given', () => {
    expect(checkedAnswer(ok)).toEqual({ topic: 'pay', name: '', answer: 'USD 100k or more', valid_until: undefined })
    expect(checkedAnswer({ topic: 'worked_at', name: '  Acme   Corp ', answer: 'No', valid_until: '2028-02-29' }))
        .toEqual({ topic: 'worked_at', name: 'Acme Corp', answer: 'No', valid_until: '2028-02-29' })
})

test.each([
    [{ ...ok, topic: 'salary' }, 'topic must be one of'],
    [{ ...ok, topic: 'toString' }, 'topic must be one of'],
    [null, 'topic must be one of'],
    [{ ...ok, answer: 5 }, 'must be text'],
    [{ ...ok, name: 'Acme' }, 'takes no name'],
    [{ topic: 'other', name: ' ', answer: 'x' }, 'say which question'],
    [{ topic: 'worked_at', name: 'x'.repeat(201), answer: 'x' }, 'over 200 characters'],
    [{ ...ok, answer: 'x'.repeat(MAX_ANSWER_CHARS + 1) }, 'over 2000 characters'],
    [{ ...ok, valid_until: '2027-02-30' }, 'must be a date'],
    [{ ...ok, valid_until: 'June 2027' }, 'must be a date'],
    [{ ...ok, valid_until: 20270630 }, 'must be a date'],
    [{ topic: 'other', name: 'SSN', answer: 'it is 123-45-6789.' }, 'Social Security number is not stored'],
    [{ topic: 'other', name: 'id', answer: '123 45 6789' }, 'Social Security number is not stored'],
    [{ topic: 'other', name: 'SSN', answer: '123456789' }, 'Social Security number is not stored'],
])('%j is refused', (input, why) => {
    expect(() => checkedAnswer(input)).toThrow(why)
})

test('a phone number is no Social Security number', () => {
    expect(checkedAnswer({ topic: 'contact', answer: '919-555-0123' }).answer).toBe('919-555-0123')
})

test('an answer is true through its last day', () => {
    expect(isExpired({ valid_until: '2027-06-30' }, '2027-06-30')).toBe(false)
    expect(isExpired({ valid_until: '2027-06-30' }, '2027-07-01')).toBe(true)
    expect(isExpired({ valid_until: null }, '2099-01-01')).toBe(false)
})

test('one answer per company or question, whatever the case; the title says which', () => {
    expect(answerKey({ topic: 'worked_at', name: 'ACME ' })).toBe(answerKey({ topic: 'worked_at', name: 'acme' }))
    expect(answerTitle({ topic: 'worked_at', name: 'Acme' })).toBe('Worked there before: Acme')
    expect(answerTitle({ topic: 'worked_at', name: '' })).toBe('Worked there before: every other company')
    expect(answerTitle({ topic: 'pay', name: '' })).toBe('Expected pay')
})

test('what must be shown to the user each time cannot be stored as usable without asking', () => {
    expect(TOPIC_IDS.filter((t) => topicOf(t).handling === 'confirm')).toEqual(['restrictions', 'government', 'messages', 'other_confirm'])
})
