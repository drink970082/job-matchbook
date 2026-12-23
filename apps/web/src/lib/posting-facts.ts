// What a posting's own text says of the things a person decides on (#595), as short quotes. Read
// from the stored description on each call: nothing is stored, no model is asked, and no verdict
// uses it. An empty list means that no such sentence was FOUND, never that the posting does not
// say it: the patterns know the common wordings only.

export const FACTS = ['pay', 'years', 'degree', 'work_authorization', 'clearance', 'work'] as const
export type PostingFacts = Record<(typeof FACTS)[number], string[]>

// As a client reads them: the quotes that were found, and the names of the facts that were not.
export function factsView(description: string | null) {
    const all = postingFacts(description)
    return {
        facts: Object.fromEntries(FACTS.filter((f) => all[f].length).map((f) => [f, all[f]])),
        facts_not_found: FACTS.filter((f) => !all[f].length),
    }
}

const QUOTE_CHARS = 180
const CURRENCY = '(?:[$€£]|\\b(?:USD|CAD|EUR|GBP|AUD|SGD|HKD|CHF|INR|PLN|RON|SEK|DKK|NOK|JPY)\\b|\\b(?:lei|kr|K\u010d|z\u0142)\\s)'
const FIGURE = '\\d{1,3}(?:[,. ]\\d{3})+(?:[.,]\\d\\d)?(?!\\d)|\\d+(?:\\.\\d+)?\\s?[kK]\\b|\\d{5,6}(?:\\.\\d\\d)?|\\d{2,3}(?:\\.\\d\\d)?'
const MONEY = new RegExp(`${CURRENCY}\\s?\\$?\\s?(${FIGURE})|(?<![\\d,.$])(${FIGURE})\\s?${CURRENCY}`
    + '|(?<![\\d,.])(\\d{2,3},\\d{3})\\s?(?:-|to|[\\u2010-\\u2015])\\s?\\$?\\d{2,3},\\d{3}', 'g')
const HOURLY = /\bhour(?:ly)?\b|\/\s?hr\b|\bper hr\b/i
const PAY_WORDS = /\bpay\b|salar|compensation|\bbase\b|\bwage|\bOTE\b|\brange\b|per (?:year|annum)|annual/i
const NOT_PAY = /\b(?:billion|million|bn|mm|raised|funding|revenue|assets|valuation|stipend|reimburse\w*|match|benefit up to|referral)\b/i
const NUMBER = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)'
const YEARS = new RegExp(`\\b${NUMBER}(?:\\s?\\(\\d{1,2}\\))?\\s?\\+?(?:\\s?(?:-|to|or|[\\u2010-\\u2015])\\s?${NUMBER}(?:\\s?\\(\\d{1,2}\\))?\\s?\\+?)?`
    + '(?:\\s(?:or more|plus|full))?[\\s-]?(?:years?|yrs?|YOE)\\b', 'gi')
const DEGREE = /\bbachelor|\bmaster(?:'|’)?s?\b(?! data)(?=.{0,25}(?:degree|in\b|or\b|,|\/))|\bph\.?\s?d\b|\bdoctora|\b(?:B\.?S|B\.?A|M\.?S|B\.?Eng|M\.?Eng)\b\.?(?=\s?(?:\/|,|\+|or\b|in\b|from\b|degree|and\b|preferred|required))|\b(?:university|college|undergraduate|graduate|advanced|technical|associate'?s?|relevant|related|4-year|four-year)\s(?:\w+\s)?degree|\bdegree\s(?:in|or|from|required|preferred)\b|\bdiploma\b/gi
const AUTHORIZATION = /\bsponsor(?:ship|ing|s|ed)?\b|\bvisas?\b|\bH-?1B\b|\bcitizenship\b|\b(?:U\.?S\.?|United States|American|EU|UK|Canadian|a|be) citizens?\b|\bcitizens? (?:or|only|and permanent)\b|\bgreen card|\bpermanent resident|\bU\.?S\.? persons?\b|\bauthori[sz]ed to work|\bwork authori[sz]ation|\bright to work\b/gi
const SPONSOR_OF_PEOPLE = /visa|immigra|H-?1B|\bemployment\b|authori[sz]|\bwork\b|candidate|applicant|\b(?:no|not|unable|offer|provide|available)\b/i
const OTHER_SPONSOR = /sponsored (?:ads|products|brands|sports|shopping|benefits|events?|by)|(?:company|employer|training|conference|event)[- ]sponsor|sponsored|executive sponsor|sponsors? of\b/i
const EQUAL_OPPORTUNITY = /regardless of|without regard|on the basis of|discriminat|protected (?:by|status|class|characteristic|veteran)|national origin|marital|gender identity|know your rights|right to work poster|e-verify/i
const CLEARANCE = /\b(?:security |secret |sci )clearance|\bpublic trust\b|\bclearance\b(?=.{0,40}(?:require|obtain|eligib|active|maintain))|\bts\/sci\b|\bpolygraph\b/gi
const DUTIES = /^(?:.{0,30}\b)?(?:what you(?:'|’)?(?:ll| will) (?:do|be doing|work on|own)|responsibilities|key job responsibilities|your (?:role|impact|responsibilities)|the role|about the (?:role|job|position|team)|job (?:summary|description|duties)|position summary|role (?:overview|summary)|day[- ]to[- ]day|in this role)\b.{0,30}$/i
const DUTIES_INLINE = /\b(?:in this role,? you|you will (?:be|work|build|design|develop|help|own)|you(?:'|’)ll (?:be|work|build|design|develop|help|own)|[Aa]s an? [A-Z][\w /&:,()-]{3,90}(?:,? you| at )|(?:is|are) (?:looking for|seeking|hiring) an?\b|responsible for)/

// Tags and the few entities boards leave in, as line breaks and characters.
const plain = (text: string) => text
    .replace(/<\s*(?:br|\/?(?:p|li|ul|ol|div|h\d|tr))\b[^>]*>/gi, '\n').replace(/<[^>\n]{1,300}>/g, ' ')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&[mn]dash;/g, '-').replace(/[ \t]+/g, ' ')

// The sentence or list line around a match, cut to QUOTE_CHARS about the match.
// "U.S. citizen", "B.S. in": a full stop inside an abbreviation ends no sentence.
const ABBREVIATION = /(?:\b[A-Za-z]|\b(?:Ph\.D|Inc|Ltd|Corp|Co|e\.g|i\.e|etc|vs|approx|Sr|Jr|St|No))$/
const endsSentence = (text: string, i: number) => text[i] !== '.' || !ABBREVIATION.test(text.slice(Math.max(0, i - 6), i))
function sentenceAt(text: string, at: number) {
    const from = Math.max(text.lastIndexOf('\n', at - 1) + 1, at - 600)
    let start = from
    for (const m of text.slice(from, at).matchAll(/[.!?;]\s+(?=[A-Z0-9(])/g)) {
        if (endsSentence(text, from + m.index!)) start = from + m.index! + m[0].length
    }
    for (const m of text.slice(at).matchAll(/\n|[.!?;](?=\s+[A-Z(])/g)) {
        if (m[0] === '\n' || endsSentence(text, at + m.index!)) return { start, end: at + m.index! }
    }
    return { start, end: text.length }
}
function quote(text: string, at: number) {
    const { start, end } = sentenceAt(text, at)
    if (end - start <= QUOTE_CHARS) return text.slice(start, end).replace(/\s+/g, ' ').trim()
    const from = Math.max(start, Math.min(at - 60, end - QUOTE_CHARS))
    const to = Math.min(end, from + QUOTE_CHARS)
    return `${from > start ? '...' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < end ? '...' : ''}`
}

function find(text: string, pattern: RegExp, keep: (sentence: string, m: RegExpMatchArray) => boolean, most: number) {
    const found: string[] = []
    let past = -1
    for (const m of text.matchAll(pattern)) {
        if (m.index! < past) continue // one quote a sentence
        const { start, end } = sentenceAt(text, m.index!)
        if (!keep(text.slice(start, end), m)) continue
        const q = quote(text, m.index!)
        past = Math.min(end, m.index! + QUOTE_CHARS)
        if (!found.includes(q)) found.push(q)
        if (found.length === most) break
    }
    return found
}

function isPay(sentence: string, m: RegExpMatchArray) {
    const raw = (m[1] ?? m[2] ?? m[3]).trim()
    const amount = Number(raw.replace(/[.,]\d\d$|[kK]$/, '').replace(/(?<=\d)[,. ](?=\d{3})|\s/g, '')) * (/k$/i.test(raw) ? 1000 : 1)
    const near = sentence.slice(Math.max(0, sentence.indexOf(m[0]) - 120), sentence.indexOf(m[0]) + 120)
    if (NOT_PAY.test(near)) return false
    return amount >= 20_000 ? m[3] === undefined || PAY_WORDS.test(near) : amount >= 10 && amount < 500 && (HOURLY.test(near) || /\bpay (?:range|rate)\b/i.test(near))
}

function duties(text: string): string[] {
    const lines = text.split('\n').map((l) => l.trim())
    const heading = lines.findIndex((l) => l.length < 80 && DUTIES.test(l.replace(/[:\s]+$/, '')))
    const after = heading < 0 ? undefined : lines.slice(heading + 1).find((l) => l.length > 40)
    if (after) return [quote(after, 0)]
    const inline = text.search(DUTIES_INLINE)
    return inline < 0 ? [] : [quote(text, inline)]
}

export function postingFacts(description: string | null): PostingFacts {
    const text = plain(description ?? '')
    return {
        pay: find(text, MONEY, isPay, 2),
        years: find(text, YEARS, (s, m) => (/experience|\bYOE\b|track record|working (?:with|in|as)/i.test(s)
            || /experience/i.test(text.slice(Math.max(0, m.index! - 40), m.index!))
            || /^\s(?:in|of (?!age|employment|service)|building|with|as|working|developing|writing|shipping|designing|programming|coding)\b/i.test(text.slice(m.index! + m[0].length))) && !/vacation|\bPTO\b|accru|anniversar|years ago/i.test(s) && !/\b(?:our|we have|founded|history|over the course of|every)\b.{0,40}years/i.test(s), 2),
        degree: find(text, DEGREE, (s) => !EQUAL_OPPORTUNITY.test(s), 2),
        work_authorization: find(text, AUTHORIZATION, (s, m) => !EQUAL_OPPORTUNITY.test(s)
            && (!/^sponsor/i.test(m[0]) || (!OTHER_SPONSOR.test(s) && SPONSOR_OF_PEOPLE.test(s))), 2),
        clearance: find(text, CLEARANCE, (s) => !EQUAL_OPPORTUNITY.test(s), 1),
        work: duties(text),
    }
}
