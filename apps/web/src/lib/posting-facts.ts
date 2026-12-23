// What a posting's own text says of the things a person decides on (#595), as short quotes. Read
// from the stored description on each call: nothing is stored, no model is asked, and no verdict
// uses it. A fact with no quote means that no such sentence was FOUND, never that the posting does
// not say it: the patterns know the common wordings only.

export const FACTS = ['pay', 'years', 'degree', 'work_authorization', 'clearance', 'work'] as const
type Fact = (typeof FACTS)[number]
export type PostingFacts = Record<Fact, string[]>

// A person can add a posting with any text (add_posting), and this runs in the web process: the
// text is cut once into sentences of at most MAX_SENTENCE, so every pattern reads a short string.
const MAX_TEXT = 100_000
const MAX_SENTENCE = 600
const QUOTE_CHARS = 180
const MOST = 2

// Tags and the few entities boards leave in, as line breaks and characters.
const plain = (text: string) => text.slice(0, MAX_TEXT)
    .replace(/<\/?(?:br|p|li|ul|ol|div|h\d|tr)\b[^<>]{0,300}>/gi, '\n').replace(/<\/?[a-z][^<>]{0,300}>/gi, ' ')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;|\u2019/g, "'").replace(/&[mn]dash;/g, '-')
    .replace(/[^\S\n]+/g, ' ')

// "U.S. citizen", "B.S. in": a full stop inside an abbreviation ends no sentence.
const ABBREVIATION = /(?:\b[A-Za-z]|\b(?:Ph\.D|Inc|Ltd|Corp|Co|e\.g|i\.e|etc|vs|approx|Sr|Jr|St|No))$/

function sentencesOf(text: string): string[] {
    const lines: string[] = []
    for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line) continue
        const last = lines.length - 1
        // A line that starts in lower case goes on from the one before ("does not\noffer").
        if (last >= 0 && /^[a-z]/.test(line) && !/[.!?:;]$/.test(lines[last]) && lines[last].length < MAX_SENTENCE) lines[last] += ` ${line}`
        else lines.push(line)
    }
    const out: string[] = []
    for (const line of lines) {
        let start = 0
        const push = (end: number) => {
            for (let s = line.slice(start, end).trim(); s; ) {
                const cut = s.length <= MAX_SENTENCE ? s.length : Math.max(s.lastIndexOf(' ', MAX_SENTENCE), MAX_SENTENCE / 2)
                const rest = s.slice(cut).trim()
                out.push(s.slice(0, cut).trim() + (rest ? '...' : ''))
                s = rest && `...${rest}`
            }
            start = end
        }
        for (const m of line.matchAll(/[.!?;] (?=[A-Z0-9(])/g)) {
            if (m[0][0] !== '.' || !ABBREVIATION.test(line.slice(Math.max(start, m.index! - 6), m.index!))) push(m.index! + 1)
        }
        push(line.length)
    }
    return out
}

// The quote for a match in sentence `i`. A question, a label or a heading takes its answer along
// ("Do you sponsor visas? No."); `whole` keeps the sentence uncut, where a "not" may stand far off.
const NEGATION = /\b(?:not?|cannot|never|unable|without|neither|nor)\b|n't\b/i
const BULLET = /^[-*\u2022\u00b7\u25cf]/
// The line that governs sentence `i` with a negation: the unfinished one before it, or the "...:" its list hangs on.
function negatedBefore(all: string[], i: number) {
    // A list keeps no bullets in most stored text: its items are the short lines with no full stop.
    const item = (s: string) => BULLET.test(s) || (s.length < 60 && !/[.!?:;]$/.test(s))
    let n = i - 1
    while (item(all[i]) && n >= 0 && n > i - 10 && item(all[n]) && !NEGATION.test(all[n])) n--
    if (n < i - 1 && !/:$/.test(all[n] ?? '')) n = i - 1
    const line = all[n] ?? ''
    return NEGATION.test(line) && (/(?::|\.\.\.)$/.test(line) || !/[.!?;]$/.test(line)) ? line : ''
}

function quote(all: string[], i: number, at: number, whole: boolean) {
    let text = all[i]
    if (i + 1 < all.length && (/[?:]$/.test(text) || (text.length < 45 && (/^(?:yes|no|not|none|available|unavailable|required|n\/a)\b/i.test(all[i + 1])
        || (whole && all[i + 1].length < 120 && !NEGATION.test(text) && NEGATION.test(all[i + 1]) && /\b(?:it|this|that|these|them)\b/i.test(all[i + 1])))))) text += ` ${all[i + 1]}`
    const chars = Array.from(text)
    if (whole) return [negatedBefore(all, i), text].filter(Boolean).join(' / ')
    if (chars.length <= QUOTE_CHARS) return text
    const from = Math.max(0, Math.min(Array.from(text.slice(0, at)).length - 60, chars.length - QUOTE_CHARS))
    const to = Math.min(chars.length, from + QUOTE_CHARS)
    return `${from > 0 ? '...' : ''}${chars.slice(from, to).join('').trim()}${to < chars.length ? '...' : ''}`
}

type Match = { at: number; weight: number } // the heavier sentences are quoted first
type Reader = (sentence: string, before: string) => Match | null

// The heaviest MOST sentences, in the order of the text; the rest are counted, never dropped unsaid.
function find(all: string[], read: Reader, whole = false): string[] {
    const hits: Array<Match & { i: number }> = []
    const seen = new Set<string>()
    all.forEach((sentence, i) => {
        const m = seen.has(sentence) ? null : read(sentence, all[i - 1] ?? '')
        if (m) { hits.push({ ...m, i }); seen.add(sentence) }
    })
    const best = [...hits].sort((a, b) => b.weight - a.weight || a.i - b.i).slice(0, MOST).sort((a, b) => a.i - b.i)
    const quotes = [...new Set(best.map((h) => quote(all, h.i, h.at, whole)))]
    return hits.length > MOST ? [...quotes, `(${hits.length - MOST} more in the description)`] : quotes
}

const CURRENCY = '(?:[$\u20ac\u00a3]|\\b(?:USD|CAD|EUR|GBP|AUD|SGD|HKD|CHF|INR|PLN|RON|SEK|DKK|NOK|JPY|lei|kr|K\u010d|z\u0142)(?![a-z]))'
const DASH = '\\s?(?:-|to|and|[\\u2010-\\u2015])\\s?'
const AMOUNT = '\\d{1,3}(?:[,. ]\\d{3})+(?:[.,]\\d\\d)?(?!\\d)|\\d{1,6}(?:\\.\\d{1,2})?(?![\\d,])'
const MONEY = new RegExp(`(${CURRENCY})?\\s?\\$?\\s?(${AMOUNT})\\s?([kK]\\b)?(?:\\s?${CURRENCY})?`
    + `(?:${DASH}(?:${CURRENCY})?\\s?\\$?\\s?(${AMOUNT})\\s?([kK]\\b)?)?(\\s?${CURRENCY})?`, 'g')
const PAY_WORDS = /\bsalar(?:y|ies)\b|\bbase (?:pay|compensation|range)|\bpay (?:range|rate|scale|band|transparency)|\bcompensation\b|\bwages?\b|\bOTE\b|\bhiring range|\bpay:|\brange for this|\bannual(?:ized)? (?:pay|base)|^\W*(?:base|range|up to):? ?(?=[$\u20ac\u00a3])/i
const PAY_JUST_BEFORE = /(?:\bsalar(?:y|ies)|\bpay|\bcompensation|\bwages?|\brange)\b[^.]{0,30}$/i
const A_YEAR = /^\s?(?:(?:per|a|an|each|\/)\s?(?:year|yr|annum)\b|annual|\((?:min|max))/i
const AN_HOUR = /^\s?(?:(?:per|an|\/)\s?(?:hour|hr)\b|hourly)/i
// A heading, with no figure or sentence of its own; the line under it is the range and no more
// (or the next sentence glued to it).
const PAY_HEADING = /^(?=.{0,79}$)[^\d.!?;$\u20ac\u00a3]*\bpay (?:range|rate|scale)\b[^\d.!?;$\u20ac\u00a3]*$/i
const NOT_PAY = /\b(?:raised|funding|revenue|assets|valuation|budget|customers|savings?|save|deals?|contracts?|spend)\b/i
const BIG = /^(?:\s?(?:billion|million|trillion|bn|mm|[MBT])\b)/i

const readPay: Reader = (s, before) => {
    if (!/\d/.test(s)) return null
    const says = PAY_WORDS.test(s) || (before.length < 80 && PAY_WORDS.test(before))
    for (const m of s.matchAll(MONEY)) {
        const [, currency, low, lowK, high, highK, after] = m
        const rest = s.slice(m.index! + m[0].trimEnd().length)
        const paid = Boolean(currency || after) || m[0].includes('$')
        if (/^401 ?k/i.test(m[0].trim()) || BIG.test(rest) || (!paid && rest.startsWith('+'))) continue
        const value = (raw: string) => Number(raw.replace(/[.,]\d\d$/, '').replace(/[,. ](?=\d{3})/g, ''))
        const amount = value(low) * (lowK || (highK && value(low) < 1000) ? 1000 : 1)
        // A figure with no currency is pay only right behind a word that says so.
        const named = paid ? says : PAY_JUST_BEFORE.test(s.slice(0, m.index!)) || (says && !PAY_WORDS.test(s))
            || /^\W{0,3}(?:annual |yearly )?(?:base|salary|compensation)\b/i.test(rest)
        const near = s.slice(m.index!, m.index! + m[0].length + 40)
        const hourly = AN_HOUR.test(rest) || (paid && (/\bhourly\b|\bper hour\b/i.test(`${before} ${s}`) || (high !== undefined && (/\bpay (?:range|rate)\b/i.test(s) || (PAY_HEADING.test(before) && /^\W*$/.test(s.slice(0, m.index!)) && /^(?:\W*$|[A-Z])/.test(rest))))))
        const period = /month/i.test(near) ? amount >= 1000 : /week/i.test(near) ? amount >= 300 : false
        const ok = (amount >= 20_000 && (named || (paid && (high !== undefined || A_YEAR.test(rest)) && !NOT_PAY.test(s))))
            || (hourly && amount >= 10 && amount < 500) || (period && paid && says)
        if (ok) return { at: m.index!, weight: (says ? 2 : 0) + (high ? 1 : 0) }
    }
    return null
}

const NUMBER = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)'
const YEARS = new RegExp(`(?<![\\d,.$])\\b${NUMBER}(?:\\s?\\(\\d{1,2}\\))?\\s?\\+?(?:${DASH}${NUMBER}(?:\\s?\\(\\d{1,2}\\))?\\s?\\+?)?`
    + '(?:\\s(?:or more|plus|full))?[\\s-]?(?:years?|yrs?|YOE)\\b|\\b\\d{1,2}\\+? months(?=\'? (?:of )?(?:\\w+ ){0,2}experience)|\\byears of experience:?\\s?\\d{1,2}\\+?', 'gi')
const YEARS_USED = /^'?\s(?:of (?!age|employment|service)|in\b|with\b|as\b|\w+ing\b|exp\b|[A-Z])/
const NOT_ASKED = /\b(?:every|first|next|past|last|course of|their) $/i
const COMPANY_YEARS = /\b(?:we(?:'ve| have)|our \w+ (?:has|have)|founded|history|has been|have been|for (?:over|more than|nearly))\b[^.]{0,40}$/i
const ASKS = /\b(?:you|you've|your|candidates?|applicants?|someone|looking for|seeking|hiring|need|needs|requires?|required|must|minimum|opening|role|position)\b/i
const NOT_WORKED = /vacation|\bPTO\b|accru|anniversar|years? ago|sabbatical/i

const readYears: Reader = (s) => {
    if (NOT_WORKED.test(s)) return null
    const none = s.search(/\bno (?:previous |prior |minimum |work |years of |professional )*experience\b/i)
    if (none >= 0) return { at: none, weight: 1 }
    for (const m of s.matchAll(YEARS)) {
        if (!/\d/.test(m[0]) && /year (?:program|term|rotation)|-year/i.test(s.slice(m.index!, m.index! + m[0].length + 12))) continue
        const ahead = s.slice(Math.max(0, m.index! - 60), m.index!)
        if (NOT_ASKED.test(ahead) || (COMPANY_YEARS.test(ahead) && !ASKS.test(ahead))) continue
        if (/experience|track record|\bYOE\b|\byou(?:'ve| have) (?:been|worked|spent)\b/i.test(s) || YEARS_USED.test(s.slice(m.index! + m[0].length))) return { at: m.index!, weight: 1 }
    }
    return null
}

const DEGREE = /\bbachelor|\bmaster's\b|\bmasters?\b(?= (?:degree|or|in (?!data)|of (?:science|arts|engineering)))|\bph\.?\s?d\b|\bdoctora|\bdiploma\b|(?<!\b(?:high|higher|some|certain|varying|great|large|strong|any|the) |\d\s?)\bdegrees?\b(?! (?:of\b|to which))/i
const DEGREE_LETTERS = /\b(?:B\.?S[cC]?|B\.?A|M\.?S[cC]?|B\.?Eng|M\.?Eng)\b\.?(?=\s?(?:\/|,|\+|in\b|from\b|degree|preferred|required|(?:or|and)\s(?:an?\s)?(?:[BM]\.?[SAE]|Ph|higher|above|equivalent|advanced|related|master|graduate)))/
const readDegree: Reader = (s) => {
    const word = s.search(DEGREE)
    const at = word < 0 ? s.search(DEGREE_LETTERS) : word
    return at < 0 ? null : { at, weight: 1 }
}

const EQUAL_OPPORTUNITY = /regardless of|without regard|on the basis of|discriminat|protected (?:by|status|class|characteristic|veteran)|national origin|marital|gender identity|know your rights|right to work poster/i
// "Visa" with a capital is also the company: it counts beside a word of immigration only.
const VISA = /\bvisas?\b|\bV(?:isa|ISA)s?\b(?= (?:[Ss]ponsor|[Ss]tatus|[Ss]upport|[Hh]older|[Tt]ransfer|[Rr]equirement|[Rr]estrict|[Aa]pplic|[Tt]ype|[Cc]ategor|or\b))|\b(?:[Ww]ork|[Ss]tudent|[Ee]mployment|[Ii]mmigration) Visas?\b|\bVisa: |\bH-?1B\b|\b[Ii]mmigration (?:sponsor|support|case)/
const SPONSOR = /\bsponsor(?:ship|ing)?\b|\b(?:be|being|been) sponsored\b/i
const OTHER_SPONSOR = /sponsor(?:ed|s)? (?:ads|products|brands|sports|shopping|benefits|events?|of)\b|(?:company|employer)[- ]sponsored|(?:training|conference|event|executive)[- ]sponsor/i
const STATUS = /\bcitizenship\b|\b(?:U\.?S\.?|United States|American|EU|UK|Canadian|an?|be) citizens?\b|\bcitizens? (?:or|only|and permanent)\b|\bgreen card|\bpermanent resident|\bU\.?S\.? persons?\b|\b(?:authori[sz]ed|eligible|permitted|authori[sz]ation|right|eligibility) to work\b|\bwork (?:authori[sz]ation|permit)/i

const readAuthorization: Reader = (s, before) => {
    const visa = VISA.test(s)
    const sponsor = SPONSOR.test(s) && (visa || !OTHER_SPONSOR.test(s))
    if (sponsor || visa) return { at: 0, weight: NEGATION.test(s) || (NEGATION.test(before) && !/[.!?;]$/.test(before)) ? 3 : 2 }
    if (!STATUS.test(s) || (EQUAL_OPPORTUNITY.test(s) && !/\bmust (?:be|have)\b/i.test(s))) return null
    return { at: 0, weight: /\bmust\b|requir|only/i.test(s) ? 2 : 1 }
}

const CLEARANCE = /\b(?:security|secret|sci|public trust|government|dod|active|current|program) clearances?\b|\bclearances? (?:level|required|is required|eligib)|\b(?:requires?|obtain|maintain|hold|possess|eligible for)\b.{0,60}\bclearances?\b|\bpublic trust\b|\btop secret\b|\bts\/sci\b|\bpolygraph\b(?! protection)/i
const readClearance: Reader = (s) => {
    const at = s.search(CLEARANCE)
    return at < 0 || /customs|clearance sale/i.test(s) ? null : { at, weight: /requir|must|active/i.test(s) ? 2 : 1 }
}

const DUTIES = /\b(?:what you(?:'ll| will) (?:do|be doing|work on|own)|(?:key |job |your |core |primary )*(?:responsibilities|duties)|your (?:role|impact)|day[- ]to[- ]day)\b|\bin this role\W*$/i
// The label and the duties in one sentence: "Job Duties: Design, develop, ...".
const DUTIES_INLINE = /^\W*(?:(?:key|job|your|core|primary|essential|main) )*(?:responsibilities|duties)(?: include)?:[-*\u2022\s]{0,4}(?=\w)/i
const NOT_DUTIES = /equal opportunity|\bmust be able\b|\bability to (?:lift|stand|sit)\b/i
const ABOUT = /\b(?:the role|about the (?:role|job|position)|job (?:summary|description)|position summary|role (?:overview|summary))\b/i
const INLINE = /\b(?:in this role,? you|you(?: will|'ll) (?:be|work|build|design|develop|help|own)|as an? [A-Z][\w /&:,()-]{3,90}(?:,? you| at )|(?:is|are) (?:looking for|seeking|hiring) an?\b|responsible for)/i

function work(all: string[]): string[] {
    for (const heading of [DUTIES, ABOUT]) {
        const i = all.findIndex((s) => s.length < 60 && !/[.!;]$|\bother duties/i.test(s) && heading.test(s))
        const next = i < 0 ? -1 : all.findIndex((s, n) => n > i && n < i + 6 && s.length > 40 && !EQUAL_OPPORTUNITY.test(s) && !/equal opportunity/i.test(s))
        if (next >= 0) return [quote(all, next, 0, false)]
        const inline = heading === DUTIES ? all.find((s) => s.length > 40 && DUTIES_INLINE.test(s) && !NOT_DUTIES.test(s) && !NEGATION.test(s) && !EQUAL_OPPORTUNITY.test(s)) : undefined
        if (inline) return [quote([inline.replace(DUTIES_INLINE, '')], 0, 0, false)]
    }
    const i = all.findIndex((s) => INLINE.test(s))
    return i < 0 ? [] : [quote(all, i, all[i].search(INLINE), false)]
}

export function postingFacts(description: string | null): PostingFacts {
    const all = sentencesOf(plain(description ?? ''))
    return {
        pay: find(all, readPay), years: find(all, readYears), degree: find(all, readDegree),
        work_authorization: find(all, readAuthorization, true), clearance: find(all, readClearance, true), work: work(all),
    }
}

// As a client reads them: the quotes that were found, and the names of the facts that were not.
export function factsView(description: string | null) {
    const all = postingFacts(description)
    return {
        facts: Object.fromEntries(FACTS.filter((f) => all[f].length).map((f) => [f, all[f]])),
        facts_not_found: FACTS.filter((f) => !all[f].length),
    }
}
