import type { Channel } from '@blog/shared'
import type { Store } from './store'

export function seed(store: Store, now = new Date()) {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const posts: [number, Channel, string, string][] = [
    [1, 'telegram', 'Планы на месяц', '10:00'],
    [3, 'instagram', 'Утро без телефона', '09:30'],
    [5, 'blog', 'Как я веду дневник', '11:00'],
    [7, 'telegram', 'Находки недели', '18:00'],
    [9, 'youtube', 'Влог: день со мной', '16:00'],
    [11, 'instagram', 'Прогулка по городу', '12:30'],
    [12, 'blog', 'Мой рабочий уголок', '10:00'],
    [14, 'telegram', '5 любимых книг', '14:00'],
    [16, 'instagram', 'За кадром съёмки', '17:00'],
    [18, 'youtube', 'Как я снимаю влоги', '15:30'],
    [20, 'telegram', 'Полезные сервисы', '09:00'],
    [22, 'blog', 'Письмо себе', '11:00'],
    [23, 'instagram', 'Плёнка из поездки', '18:30'],
    [25, 'telegram', 'Ответы на вопросы', '13:00'],
    [27, 'youtube', 'Разбор гардероба', '19:00'],
    [28, 'blog', 'Итоги месяца', '12:00'],
  ]
  for (const [day, channel, title, time] of posts) {
    store.create({ title, channel, time, notes: '', date: `${month}-${String(day).padStart(2, '0')}`,
      status: day < now.getDate() ? 'published' : day % 5 === 0 ? 'draft' : 'planned' })
  }
  const ideas: [Channel, string, string][] = [
    ['instagram', 'Места для прогулок', 'Собрать маршрут на выходные.'],
    ['telegram', 'Плейлист для работы', 'Что я слушаю, когда пишу.'],
    ['blog', 'Мой домашний сад', 'Как ухаживать за растениями в квартире.'],
    ['telegram', 'Как я планирую неделю', 'Показать разворот ежедневника и список дел.'],
    ['youtube', 'Что в моей фотосумке?', 'Камера, объективы и любимые аксессуары.'],
    ['instagram', 'Топ-5 кофеен города', 'Пройтись по любимым местам и выбрать лучший фильтр.'],
  ]
  for (const [channel, title, notes] of ideas) {
    store.create({ title, channel, notes, date: null, time: null, status: 'draft' })
  }
}
