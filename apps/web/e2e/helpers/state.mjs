// The Jobs state filter (DiscoveredJobsTable): a radio group labelled State.
const LABEL = { kept: 'Kept', in_progress: 'In progress', cut: 'Cut', closed: 'Closed' }

export const stateChoice = (page, state) =>
    page.getByRole('radiogroup', { name: 'State' }).getByRole('radio', { name: LABEL[state], exact: true })

export const chooseState = (page, state) => stateChoice(page, state).check()
