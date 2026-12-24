import type { ProfileField } from '@/lib/candidate-profile'

// The sections of Settings, in the order of its menu: /settings?section=<id>, the first by default.
// `fields`: the profile fields a section edits. The first three are one form, saved together.
export const SETTINGS_SECTIONS = [
    { id: 'requirements', label: 'What you need', fields: ['work_authorization', 'security_clearance', 'locations', 'min_base_salary',
        'max_required_years', 'exclude_internships', 'exclude_contract'] },
    { id: 'work', label: 'Work you want', fields: ['target_roles', 'open_to', 'not_interested', 'title_include', 'title_exclude', 'max_age_days'] },
    { id: 'background', label: 'Background', fields: ['education', 'experience'] },
    { id: 'answers', label: 'Application answers', fields: [] },
    { id: 'provider', label: 'AI provider', fields: [] },
    { id: 'ai-client', label: 'AI client', fields: [] },
    { id: 'fetching', label: 'Fetching', fields: [] },
    { id: 'categories', label: 'Categories', fields: [] },
] as const satisfies readonly { id: string; label: string; fields: readonly ProfileField[] }[]

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']
export type ProfileSection = 'requirements' | 'work' | 'background'

export const settingsSection = (asked: string | null | undefined): SettingsSection =>
    SETTINGS_SECTIONS.find((s) => s.id === asked)?.id ?? 'requirements'
export const settingsHref = (id: SettingsSection) => `/settings?section=${id}`
