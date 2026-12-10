import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const source = 'https://www.hkcec.com/en/event-calendar'
const entities = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' }
const eventKey = ({ title, startDate, endDate }) => JSON.stringify([title, startDate, endDate])

function plainText(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (!code.startsWith('#')) return entities[code.toLowerCase()] ?? entity
    const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return value <= 0x10ffff ? String.fromCodePoint(value) : entity
  }).replace(/\s+/g, ' ').trim()
}

function isoDate(value) {
  const [day, month, year] = value.split('/')
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : null
}

export function parseHkcecEvents(html) {
  const events = new Map()
  // Bound each row at the next title so a missing field cannot pick up the next event's access.
  for (const row of html.split(/<div\s+class=["']event-title["'][^>]*>/i).slice(1)) {
    const heading = row.match(/^([\s\S]*?)<\/div>/i)?.[1] ?? ''
    const [titleHtml, datesHtml = ''] = heading.split(/<br\s*\/?\s*>/i)
    const title = plainText(titleHtml)
    const dates = plainText(datesHtml).match(/^(\d{1,2}\/\d{1,2}\/\d{4})(?:\s*[-–—]\s*(\d{1,2}\/\d{1,2}\/\d{4}))?$/)
    const accessHtml = row.match(/<div\s+class=["']event-nature["'][^>]*>\s*<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? ''
    const access = plainText(accessHtml)
    if (!title || !dates || !access || access === 'By Invitation') continue

    const startDate = isoDate(dates[1])
    const endDate = isoDate(dates[2] ?? dates[1])
    if (!startDate || !endDate || endDate < startDate) continue

    const organiserHtml = row.match(/<div\s+class=["']event-organiser["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? ''
    const organiserLink = organiserHtml.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? ''
    const event = { title, startDate, endDate, access, organiser: plainText(organiserLink) || null }
    events.set(eventKey(event), event)
  }
  return [...events.values()]
}

async function fetchPage(page) {
  if (page > 0) await setTimeout(2_000)
  const response = await fetch(`${source}?page=${page}`, {
    headers: { 'User-Agent': 'stitch-events bot (+https://github.com/mtrcow/stitch-events)' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`HKCEC page ${page}: HTTP ${response.status}`)
  return response.text()
}

export async function updateHkcec({
  loadPage = fetchPage,
  output = new URL('../hkcec.json', import.meta.url),
  now = new Date(),
} = {}) {
  const previous = await readFile(output, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  const updated = new Date(now.getTime() + 8 * 60 * 60_000).toISOString().replace('Z', '+08:00')
  const today = updated.slice(0, 10)
  const eventsByKey = new Map()
  for (let page = 0; page < 15; page++) {
    const size = eventsByKey.size
    for (const event of parseHkcecEvents(await loadPage(page))) {
      eventsByKey.set(eventKey(event), event)
    }
    if (size === eventsByKey.size) break
  }

  const events = [...eventsByKey.values()]
    .filter(event => event.endDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title) || a.endDate.localeCompare(b.endDate))
    .map(({ title, startDate, endDate, access }) => {
      const slug = title.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'event'
      return {
        id: `hkcec-${slug}-${startDate}`,
        title,
        venue: '會展',
        area: '灣仔',
        category: /concert|演唱會|live|tour/i.test(title) ? 'concert' : 'exhibition',
        access,
        startDate,
        endDate,
        source,
      }
    })

  const previousCount = previous ? previous.events.length : 0
  if (events.length === 0 || events.length < previousCount * 0.3) {
    throw new Error(`HKCEC safety check failed: ${events.length} current events (previously ${previousCount}); keeping hkcec.json`)
  }
  if (previous?.version === 1 && previous.source === source && JSON.stringify(previous.events) === JSON.stringify(events)) {
    return events.length
  }

  const temporary = new URL(`${output.href}.${process.pid}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify({ version: 1, updated, source, events }, null, 2)}\n`)
    await rename(temporary, output)
  } finally {
    await rm(temporary, { force: true })
  }
  return events.length
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const count = await updateHkcec()
    console.log(`hkcec.json has ${count} current events`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
