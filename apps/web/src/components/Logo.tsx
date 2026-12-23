// The mark (docs/images/logo.svg): two rows cut, one match left. Drawn on lucide's grid so it sits
// beside the nav icons. The cut rows take the one color that means cut; the head takes the text color.
export function Logo({ className }: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" strokeWidth={2} strokeLinecap="round" aria-hidden="true" className={className}>
            <path d="M3 5h18" className="stroke-destructive" />
            <path d="M4 15 15.2 10.6" strokeLinecap="butt" className="stroke-[#a8a29b] dark:stroke-[#8c857d]" />
            <ellipse cx="17.4" cy="9.75" rx="3" ry="1.65" transform="rotate(-21.4 17.4 9.75)" className="fill-current" />
            <path d="M3 19h18" className="stroke-destructive" />
        </svg>
    )
}
