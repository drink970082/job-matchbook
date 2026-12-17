import { getStatusColor } from '@/lib/application-status'

describe('getStatusColor', () => {
    test.each([
        ['Applied', 'blue'],
        ['Screening', 'purple'],
        ['Interviewing', 'amber'],
        ['Offer', 'emerald'],
        ['Accepted', 'emerald'],
        ['Rejected', 'red'],
        ['Withdrew', 'slate'],
        ['Totally Unknown Status', 'gray'],
    ])('%s maps to the %s color family', (status, family) => {
        const c = getStatusColor(status)
        expect(c.bg).toContain(family)
        expect(c.text).toContain(family)
        expect(c.dot).toContain(family)
    })
})
