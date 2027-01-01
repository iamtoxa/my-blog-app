import { channels, statuses } from '@blog/shared'
import { z } from 'zod'

export const id = z.uuid('Некорректный идентификатор')

export const ideaFields = z.strictObject({
  title: z.string('Укажите заголовок').trim().min(1, 'Укажите заголовок')
    .max(140, 'Заголовок не должен превышать 140 символов'),
  notes: z.string('Заметки должны быть строкой').max(10000, 'Заметки не должны превышать 10000 символов'),
  channel: z.enum(channels, 'Неизвестный канал'),
})

export const publicationFields = ideaFields.extend({
  date: z.iso.date('Укажите существующую дату в формате ГГГГ-ММ-ДД'),
  time: z.string('Укажите время в формате ЧЧ:ММ')
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время в формате ЧЧ:ММ').nullable(),
  status: z.enum(statuses, 'Неизвестный статус'),
})

export const itemInput = publicationFields.extend({
  date: publicationFields.shape.date.nullable(),
}).refine(input => input.date !== null || (input.time === null && input.status === 'draft'), {
  message: 'Идея должна иметь статус draft и не может содержать время',
})
