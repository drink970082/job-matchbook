'use client'

import { useId } from 'react'

// One choice among a few, all in view: native radios styled as a segmented control, so arrow keys
// move between them and a screen reader announces the group by its label.
export function Segmented<T extends string>({ label, options, value, onChange }: {
    label: string
    options: readonly { value: T; label: string }[]
    value: T
    onChange: (value: T) => void
}) {
    const name = useId()
    return (
        <div role="radiogroup" aria-label={label} className="inline-flex h-9 items-center rounded-md bg-muted p-0.5">
            {options.map((o) => (
                <label key={o.value}
                    className="relative flex h-8 cursor-pointer items-center rounded-[calc(var(--radius)-2px)] px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-[0_0_0_1px_var(--border)] has-focus-visible:outline-2 has-focus-visible:outline-ring">
                    <input type="radio" name={name} value={o.value} checked={value === o.value}
                        onChange={() => onChange(o.value)} className="absolute inset-0 cursor-pointer opacity-0" />
                    {o.label}
                </label>
            ))}
        </div>
    )
}
