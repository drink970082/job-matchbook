import { act } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server.node'

import { SankeyChart } from '../SankeyChart'

const DATA = [
    { from: 'Applied', to: 'Screening', value: 3 },
    { from: 'Screening', to: 'Rejected', value: 1 },
]

// The server renders a <title> as one flattened string, while the client expects one
// text node per JSX child, so `<title>{name}: {value}</title>` failed to hydrate
// (React errors 418/423 on /applications) - every tooltip must be a single string.
it('hydrates the server HTML without a mismatch', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const chart = <SankeyChart data={DATA} />
    const container = document.createElement('div')
    container.innerHTML = renderToString(chart)
    document.body.appendChild(container)
    const onRecoverableError = jest.fn()

    await act(async () => {
        hydrateRoot(container, chart, { onRecoverableError })
    })

    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect(container.querySelector('rect title')?.textContent).toBe('Applied: 3')
    consoleError.mockRestore()
})
