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
    'Over 85,000+ companies use us.', 'We manage $124 trillion of assets.',
])('money that is no pay is not: %s', (text) => { expect(of('pay', text)).toEqual([]) })

test.each([
    '2+ years of experience with Go', 'Minimum of one (1) year of cumulative work experience', '3-5 years building backend services',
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
    'Benefits: conference and training sponsorship', 'We serve and safeguard citizens and consumers',
])('equal opportunity text and other sponsors are not: %s', (text) => { expect(of('work_authorization', text)).toEqual([]) })

test('a clearance is quoted, HTML and entities are read as text, and a long sentence is cut around the match', () => {
    expect(of('clearance', '<ul><li>Ability to obtain a <b>Secret</b> clearance</li><li>R&amp;D</li></ul>')).toEqual(['Ability to obtain a Secret clearance'])
    const [cut] = of('years', `${'word '.repeat(60)}needs 4 years of experience ${'more '.repeat(60)}`)
    expect(cut).toMatch(/^\.\.\..*4 years of experience.*\.\.\.$/)
    expect(cut.length).toBeLessThan(190)
})

test('at most two quotes a fact, and none is reported as not found, never as absent', () => {
    expect(of('pay', ['$100,000', '$110,000', '$120,000'].map((p) => `Base salary ${p}`).join('\n'))).toHaveLength(2)
    expect(factsView(null)).toEqual({ facts: {}, facts_not_found: ['pay', 'years', 'degree', 'work_authorization', 'clearance', 'work'] })
})
