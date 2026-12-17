import { ACTORS, type Actor } from '@/lib/constants'
import { Refusal } from '@/lib/refusal'

// A LIKE pattern for a literal substring: '!' escapes itself, '%' and '_' (use ESCAPE '!').
export function likeLiteral(value: string): string {
    return `%${value.replace(/[!%_]/g, (char) => `!${char}`)}%`
}

// Server Actions are callable with arbitrary arguments, so the actor is checked, not trusted.
export function checkedActor(actor: unknown): Actor {
    if (!(ACTORS as readonly unknown[]).includes(actor)) throw new Refusal('Invalid actor')
    return actor as Actor
}
