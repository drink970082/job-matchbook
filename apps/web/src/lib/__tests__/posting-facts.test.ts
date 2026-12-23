import { factsView, postingFacts } from '@/lib/posting-facts'

const of = (fact: keyof ReturnType<typeof postingFacts>, text: string) => postingFacts(text)[fact]

test.each([
    'US: $174000 - $252000 (USD) + 15% bonus target',
    'The base pay range is USD $102,100 - $202,200 per year.',
    'Salary Range: $150 000,00 - $175 000,00',
    'Compensation: $140K-$180K',
    'Pay Range $29.00 - $33.34',
    'This is $30-40 per hour.',
    'The typical base pay range is lei 210,900.00 - lei 358,400.00 per year.',
])('pay is quoted: %s', (text) => { expect(of('pay', text)).toEqual([text]) })

test.each([
    "We've raised $230 million from investors.", 'Commuter benefit: $150/month.', 'With $43M in funding we grow fast.',
    'Over 85,000+ companies use us.', 'Compensation and benefits: 401k', 'We manage $124 trillion of assets.',
])('money that is no pay is not: %s', (text) => { expect(of('pay', text)).toEqual([]) })

test.each([
    'The base salary range is $120,000 - $150,000, plus equity, 401(k) match and more.', 'Salary Range: $120-150K', 'Annual salary: 95,000',
    'Salary: $8,000 - $10,000 per month', 'Compensation: $180,000 + referral bonus',
])('pay beside benefits, or in another format, is quoted: %s', (text) => { expect(of('pay', text)).toEqual([text]) })

test.each([
    'Our ideal candidate has 5+ years of experience', '5+ years Python', 'Years of experience: 5+', 'No previous work experience needed', '2+ years of experience with Go', 'Minimum of one (1) year of cumulative work experience', '3-5 years building backend services',
    'Experience: 0\u20132 years (internships acceptable)',
])('years asked are quoted: %s', (text) => { expect(of('years', text)).toEqual([text]) })

test.each([
    'We have delivered software for over 20 years.', '13 vacation days in the first three years of employment, with experience.',
    'A background check every two years thereafter.', 'It all began 25 years ago.',
])('other years are not: %s', (text) => { expect(of('years', text)).toEqual([]) })

test.each(['B.S. in Computer Science or similar', 'BS + 5 years of experience', "Bachelor's or Master's degree in Math", 'PhD preferred'])(
    'a degree is quoted: %s', (text) => { expect(of('degree', text)).toEqual([text]) })
test('a high degree of ownership and master data are no degree', () => {
    expect(of('degree', 'You work with a high degree of ownership on Master Data Management in the cloud')).toEqual([])
})

test.each([
    'We do not offer visa sponsorship', 'Must be a U.S. citizen or permanent resident', 'Legally authorized to work in the United States',
    'The Company may not be able to support future H-1B sponsorship',
])('work authorization is quoted: %s', (text) => { expect(of('work_authorization', text)).toEqual([text]) })

test.each([
    'We hire without regard to age, ancestry, citizenship or color', 'You will build the Sponsored Ads business',
    'Benefits: conference and training sponsorship', 'We serve and safeguard citizens and consumers', 'We serve private-market sponsors and investors',
])('equal opportunity text and other sponsors are not: %s', (text) => { expect(of('work_authorization', text)).toEqual([]) })

test('a clearance is quoted, HTML and entities are read as text, and a long sentence is cut around the match', () => {
    expect(of('clearance', '<ul><li>Ability to obtain a <b>Secret</b> clearance</li><li>R&amp;D</li></ul>')).toEqual(['Ability to obtain a Secret clearance'])
    const [cut] = of('years', `${'word '.repeat(60)}needs 4 years of experience ${'more '.repeat(60)}`)
    expect(cut).toMatch(/^\.\.\..*4 years of experience.*\.\.\.$/)
    expect(cut.length).toBeLessThan(190)
})

test.each([
    ['Do you sponsor visas? No.', 'Do you sponsor visas? No.'],
    ['Visa sponsorship:\nNo', 'Visa sponsorship: No'],
    ['Visa Sponsorship\nNot available', 'Visa Sponsorship Not available'],
    ['Acme does not\noffer visa sponsorship.', 'Acme does not offer visa sponsorship.'],
    [`We are not, ${'given our size, '.repeat(15)}able to sponsor visas.`, `We are not, ${'given our size, '.repeat(15)}able to sponsor visas.`],
])('a quote keeps its "no": %j', (text, quoted) => { expect(of('work_authorization', text)).toEqual([quoted]) })

test.each([
    ['We do not provide\nH-1B visa sponsorship.', 'We do not provide / H-1B visa sponsorship.'],
    ['We do not offer:\n- Visa sponsorship\n- Relocation', 'We do not offer: / - Visa sponsorship'],
    ['We do not offer:\n- Relocation\n- Visa sponsorship', 'We do not offer: / - Visa sponsorship'],
    ['What we cannot offer\nVisa sponsorship', 'What we cannot offer / Visa sponsorship'],
    ['We do not offer:\nRelocation\nVisa sponsorship', 'We do not offer: / Visa sponsorship'],
    ['Visa Sponsorship\nWe do not offer it.', 'Visa Sponsorship We do not offer it.'],
    // An unrelated "no" stays a line of its own.
    ['No travel required\nWe sponsor H-1B visas', 'No travel required / We sponsor H-1B visas'],
    ['We offer:\nRelocation\nVisa sponsorship', 'Visa sponsorship'],
])('a "no" on the line before comes along: %j', (text, quoted) => { expect(of('work_authorization', text)).toEqual([quoted]) })

test('a refusal in a sentence past the longest one read keeps its "not"', () => {
    const [q] = of('work_authorization', `${'word '.repeat(114)}and we do not under any circumstances offer visa sponsorship ${'word '.repeat(20)}`)
    expect(q).toMatch(/do not under any.*visa sponsorship/)
})

test.each([
    'We are looking for someone with 5+ years of experience in Go.', 'We are hiring a developer with 3+ years of Python',
    'Every candidate needs 5+ years of experience', 'You have been in the industry for more than 5 years',
    'We have an opening for an engineer with 5+ years of experience', '3+ years of experience (background check required)',
    '24 months of experience in the job offered',
])('years asked in a sentence about us or you are quoted: %s', (text) => { expect(of('years', text)).toEqual([text]) })

test.each(['$150,000 per year', '$150,000/yr', 'US$120,000 a year', 'Zone A: $131,300 (min) $193,000 (max)', 'Salary: $150,000+', '$45/hour', 'Base: $150,000', 'Up to $180,000', 'Range: $120k', '120k-150k base salary'])(
    'a lone figure with a period is pay: %s', (text) => { expect(of('pay', text)).toEqual([text]) })
test.each([
    'Full-time, 40 hours per week, competitive compensation.', 'Our customer base of 50,000 companies trusts us.', 'A knowledge base with 30,000 articles',
])('a figure beside a pay word is not yet pay: %s', (text) => { expect(of('pay', text)).toEqual([]) })

test.each(['Visa: not provided', 'Employer sponsorship is not available for this role.', 'We do not offer company sponsorship.', 'Applicants who need to be sponsored will not be considered'])(
    'a refusal without the word visa is quoted: %s', (text) => { expect(of('work_authorization', text)).toEqual([text]) })
test('Visa the company is no visa', () => {
    expect(of('work_authorization', 'Visa is a world leader in digital payments.\nVisa requires three days in the office.\nMust be authorized to work in the US.'))
        .toEqual(['Must be authorized to work in the US.'])
})

test.each(['Keep p99 latency under 50 ms and scale it.', 'Work with BA and QA teams.', 'Rotate the camera 360 degrees.'])(
    'no degree: %s', (text) => { expect(of('degree', text)).toEqual([]) })

test.each([
    ['You will build APIs for merchants.\nOther duties may be assigned.\nBenefits include medical, dental and vision insurance.', 'You will build APIs for merchants.'],
    ['In this role you will build payment APIs.\nWe have offices in many places all over the world.', 'In this role you will build payment APIs.'],
])('the work is no benefit: %j', (text, quoted) => { expect(of('work', text)).toEqual([quoted]) })

test('at most two quotes a fact, the deciding ones first, and the rest are counted', () => {
    expect(of('work_authorization', 'Must be authorized to work in the US.\nGreen card holders are checked at hire.\nWe do not offer visa sponsorship.'))
        .toEqual(['Must be authorized to work in the US.', 'We do not offer visa sponsorship.', '(1 more in the description)'])
    expect(of('pay', 'You will own a $500,000 media budget.\nOur customers save $100,000 per year.\nBase salary: $120,000 - $150,000'))
        .toEqual(['Base salary: $120,000 - $150,000'])
})

test('nothing found is reported as not found, never as absent', () => {
    expect(factsView(null)).toEqual({ facts: {}, facts_not_found: ['pay', 'years', 'degree', 'work_authorization', 'clearance', 'work'] })
})

test('the duties are the work, not the team or the company', () => {
    expect(of('work', 'About the job\nAcme was founded in 1990 and has offices in many places.\nResponsibilities\nBuild payment services for merchants everywhere.'))
        .toEqual(['Build payment services for merchants everywhere.'])
})

// add_posting stores up to 100,000 characters, and the read is synchronous in the web process.
test.each(['sponsor ', '<br', '5 years ', '$120,000 ', '<', 'x\n', '111 ', '1. ', '- no\n'])('hostile text %j is read in bounded time', (unit) => {
    const start = performance.now()
    postingFacts(unit.repeat(100_000 / unit.length))
    expect(performance.now() - start).toBeLessThan(1000)
})

test('a quote never splits a character', () => {
    const [q] = of('years', `${'\u{1F600}'.repeat(100)} 5 years of experience ${'\u{1F600}'.repeat(100)}`)
    expect(q.isWellFormed()).toBe(true)
})

test('an hourly range under a pay heading is quoted, the same figures elsewhere are not', () => {
    expect(of('pay', 'Pay range and Other Compensation & Benefits:\n$35.35 - $53.05')).toEqual(['$35.35 - $53.05'])
    expect(of('pay', 'Commuter benefits:\n$35.35 - $53.05')).toEqual([])
})

test.each([
    ['Pay range: $90,000 - $120,000\nCommuter benefit: $50 - $150 monthly', ['Pay range: $90,000 - $120,000']],
    ['Pay range: $90,000 - $120,000\n$50 - $150', ['Pay range: $90,000 - $120,000']],
    ['See our pay scale online.\nOur product costs $15 - $30 per user.', []],
    ['Pay Range\n$20 - $40 copay for doctor visits', []],
    ['We pay scale-ups $50 to $100 per seat', []],
])('a small range near a word of pay is not pay: %j', (text, quoted) => { expect(of('pay', text)).toEqual(quoted) })

test.each([
    'Responsibilities: Acme is an equal opportunity employer and does not discriminate.',
    'Responsibilities: This position has no supervisory responsibilities at all.',
    'Essential Duties: Must be able to lift 50 pounds and stand for 8 hours a day.',
])('a label followed by no duty leaves the better quote: %s', (line) => {
    expect(of('work', `About the role\nYou will build the payments platform that moves money for banks.\n${line}`))
        .toEqual(['You will build the payments platform that moves money for banks.'])
})

test('duties behind their label in one sentence are the work; a line on other duties is not', () => {
    expect(of('work', '<p>Entity: Acme, Inc.</p><p>Job Duties: Design, develop, troubleshoot and test software. May telecommute.</p>'))
        .toEqual(['Design, develop, troubleshoot and test software.'])
    expect(of('work', 'Job Duties: - Design and develop software for banks.')).toEqual(['Design and develop software for banks.'])
    expect(of('work', 'Acme makes software for banks.\nOther duties: as assigned by the manager from time to time.')).toEqual([])
})
