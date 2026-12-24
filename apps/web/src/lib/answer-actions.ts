'use server'

import { prisma } from '@/lib/db'
import type { Actor } from '@/lib/constants'
import { checkedActor } from '@/lib/action-helpers'
import { Refusal, refused } from '@/lib/refusal'
import {
    answerKey, answerTitle, checkedAnswer, MAX_ANSWERS, TOPIC_IDS, type AnswerInput, type StoredAnswer,
} from '@/lib/application-answers'

// The application answers (lib/application-answers.ts), in the order of the topics.
export async function getApplicationAnswers(): Promise<StoredAnswer[]> {
    const rows = await prisma.application_answers.findMany({ orderBy: { id: 'asc' } }) as StoredAnswer[]
    return rows.sort((a, b) => TOPIC_IDS.indexOf(a.topic) - TOPIC_IDS.indexOf(b.topic))
}

// Saves the given answers, all or none; an empty one is taken away. `was` is what the Settings form showed
// as stored when each edit began, text and day (null: nothing): when another writer changed it since, nothing is
// saved and the refusal says so. `previous` undoes the save. The audit rows name the answer and never
// hold its text, so one taken away is gone.
export async function saveApplicationAnswers(inputs: unknown[], actor: Actor = 'web', was?: (Pick<AnswerInput, 'answer' | 'valid_until'> | null)[]) {
    try {
        checkedActor(actor)
        if (!Array.isArray(inputs) || !inputs.length || inputs.length > MAX_ANSWERS) throw new Refusal(`Give 1 to ${MAX_ANSWERS} answers`)
        const given = inputs.map(checkedAnswer)
        if (new Set(given.map(answerKey)).size < given.length) throw new Refusal('Two of these answers are for the same question')
        const data = await prisma.$transaction(async (tx) => {
            const stored = new Map((await tx.application_answers.findMany() as StoredAnswer[]).map((r) => [answerKey(r), r]))
            const now = new Date().toISOString()
            const saved: AnswerInput[] = [], removed: AnswerInput[] = [], previous: AnswerInput[] = []
            for (const [i, g] of given.entries()) {
                const before = stored.get(answerKey(g))
                // An answer given without a day keeps the stored one: it is never lost unsaid.
                const row: AnswerInput = { ...g, valid_until: g.valid_until === undefined ? before?.valid_until ?? null : g.valid_until }
                if (was && ((was[i]?.answer ?? null) !== (before?.answer ?? null) || (was[i]?.valid_until ?? null) !== (before?.valid_until ?? null))) {
                    throw new Refusal(`Not saved: "${answerTitle(row)}" was changed since this page showed it. Check it, then save again`)
                }
                if (before ? before.answer === row.answer && before.valid_until === row.valid_until : !row.answer) continue
                // The name keeps its first spelling.
                previous.push(before ? { topic: before.topic, name: before.name, answer: before.answer, valid_until: before.valid_until }
                    : { ...row, answer: '', valid_until: null })
                const { id } = !row.answer ? await tx.application_answers.delete({ where: { id: before!.id } })
                    : before ? await tx.application_answers.update({ where: { id: before.id },
                        data: { answer: row.answer, valid_until: row.valid_until, actor, updated_at: now } })
                        : await tx.application_answers.create({ data: { ...row, actor, updated_at: now } })
                ;(row.answer ? saved : removed).push(row)
                await tx.audit_log.create({ data: { at: now, actor, action: !row.answer ? 'remove' : before ? 'update' : 'add',
                    entity: 'application_answers', entity_id: id, payload: JSON.stringify({ topic: row.topic, name: before?.name ?? row.name }) } })
            }
            if (await tx.application_answers.count() > MAX_ANSWERS) throw new Refusal(`At most ${MAX_ANSWERS} answers are stored`)
            return { saved, removed, previous }
        })
        return { success: true as const, data }
    } catch (error) {
        return refused(error)
    }
}
