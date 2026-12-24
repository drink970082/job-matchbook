'use client'

import { useRef } from 'react'
import { AiClientSettings } from './AiClientSettings'
import { ApplicationAnswers } from './ApplicationAnswers'
import { CandidateProfileForm } from './CandidateProfileForm'
import { CategoriesEditor } from './CategoriesEditor'
import { ProviderSettings } from './ProviderSettings'
import { SourceSettings } from './SourceSettings'
import type { McpTemplates } from '@/lib/mcp/templates'
import type { ProfileSection, SettingsSection } from '@/lib/settings-sections'
import { useSectionInAddress, useSectionInView, useSettingsSection } from '@/lib/use-settings-section'

const PROFILE: readonly SettingsSection[] = ['requirements', 'work', 'background'] satisfies ProfileSection[]

// Settings shows one section at a time. The others stay mounted, hidden: what was typed there is
// kept until it is saved or the page is left.
export function SettingsSections({ templates, url, categories }: { templates: McpTemplates; url: string; categories: string[] }) {
    const active = useSettingsSection()
    const top = useRef<HTMLDivElement>(null)
    useSectionInAddress(active)
    useSectionInView(top)
    const profile = PROFILE.includes(active)
    return (
        <div ref={top} className="max-w-2xl scroll-mt-8">
            <div hidden={!profile}><CandidateProfileForm section={profile ? active as ProfileSection : 'requirements'} /></div>
            <div hidden={active !== 'answers'}><ApplicationAnswers /></div>
            <div hidden={active !== 'provider'}><ProviderSettings /></div>
            <div hidden={active !== 'ai-client'}><AiClientSettings templates={templates} url={url} /></div>
            <div hidden={active !== 'fetching'}><SourceSettings /></div>
            <div hidden={active !== 'categories'}><CategoriesEditor initial={categories} /></div>
        </div>
    )
}
