// A page's title on the canvas, a line on what the page holds, and its actions on the right.
export function PageHeader({ title, children, actions }: {
    title: string
    children?: React.ReactNode
    actions?: React.ReactNode
}) {
    return (
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0 space-y-1">
                <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
                {children && <p className="max-w-[70ch] text-sm text-muted-foreground">{children}</p>}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
    )
}
