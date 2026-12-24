// The steps of the setup page (/setup), in order.
export const SETUP_STEPS = [
    { id: 'profile', label: 'Your profile' },
    { id: 'companies', label: 'Companies' },
    { id: 'provider', label: 'AI provider' },
    { id: 'fetch', label: 'First fetch' },
    { id: 'postings', label: 'Your first postings' },
] as const

export type SetupStep = (typeof SETUP_STEPS)[number]['id']

export const setupHref = (step: SetupStep) => `/setup?step=${step}`
export const isSetupStep = (v: unknown): v is SetupStep => SETUP_STEPS.some(({ id }) => id === v)
export const stepIndex = (step: SetupStep) => SETUP_STEPS.findIndex(({ id }) => id === step)
