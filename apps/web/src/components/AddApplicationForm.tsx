'use client'

import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as z from 'zod'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Plus } from 'lucide-react'
import { todayISO } from '@/lib/utils'

const formSchema = z.object({
  company_name: z.string().regex(/\S/, 'Company name is required'),
  job_title: z.string().regex(/\S/, 'Job title is required'),
  application_url: z.string().optional(),
  category: z.string().optional(),
  date_applied: z.string().min(1, 'Date is required'),
  notes: z.string().optional(),
})

export type NewApplication = z.infer<typeof formSchema>

interface AddApplicationFormProps {
  categories: string[]
  // Whether the application was added: the form keeps what was typed when it was not.
  onSubmit: (data: NewApplication) => Promise<boolean>
}

export function AddApplicationForm({ categories, onSubmit }: AddApplicationFormProps) {
  const defaultCategory = categories[0] ?? ''
  const form = useForm<NewApplication>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      company_name: '',
      job_title: '',
      application_url: '',
      category: defaultCategory,
      date_applied: todayISO(),
      notes: '',
    },
  })

  const handleSubmit = async (data: NewApplication) => {
    if (!(await onSubmit(data))) return
    form.reset({
      company_name: '',
      job_title: '',
      application_url: '',
      category: defaultCategory,
      date_applied: todayISO(),
      notes: '',
    })
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)}>
        {/* Locked while the add is in flight: one submit adds once, and the reset wipes nothing typed since. */}
        <fieldset disabled={form.formState.isSubmitting} className="min-w-0 space-y-3">
          <FormField
            control={form.control}
            name="company_name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Company</FormLabel>
                <FormControl>
                  <Input placeholder="Company Name" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="job_title"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Job Title</FormLabel>
                <FormControl>
                  <Input placeholder="Job Title" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="application_url"
            render={({ field }) => (
              <FormItem>
                <FormLabel>URL</FormLabel>
                <FormControl>
                  <Input placeholder="https://..." {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid grid-cols-2 gap-3">
            <FormField
              control={form.control}
              name="category"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Category</FormLabel>
                  <FormControl>
                    <select
                      {...field}
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {categories.map((category) => (
                        <option key={category} value={category}>
                          {category}
                        </option>
                      ))}
                    </select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="date_applied"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Date</FormLabel>
                  <FormControl>
                    <Input type="date" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="notes"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Notes</FormLabel>
                <FormControl>
                  <Input placeholder="Optional notes..." {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" className="w-full">
            <Plus className="mr-2 h-4 w-4" /> Add Application
          </Button>
        </fieldset>
      </form>
    </Form>
  )
}
