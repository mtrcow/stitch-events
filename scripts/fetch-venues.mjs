// 每日讀取啟德體育園、亞博同西沙 GO PARK 官方網站，更新 events.json 入面三個場館嘅大型活動。
// 只抄官方公佈嘅活動名、日期、開場時間、場地；冇公佈嘅寫 null，唔估。
// 人手加嘅活動（例如西九）程式搵唔到就原封不動保留。
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// www.kaitaksportspark.com.hk 會彈防機械人驗證；冇 www 嘅官方網址照常提供同一頁。
export const KAI_TAK_ORIGIN = 'https://kaitaksportspark.com.hk'
const KAI_TAK_SITEMAP = 'https://www.kaitaksportspark.com.hk/sitemap.xml'
export const AWE_ORIGIN = 'https://www.asiaworld-expo.com'
const AWE_LIST = `${AWE_ORIGIN}/zh-tc/whats-on/upcoming-events/`
export const SAI_SHA_ORIGIN = 'https://www.goparksaisha.hk'
const SAI_SHA_LIST = `${SAI_SHA_ORIGIN}/tc/happenings/`
const SAI_SHA_SITEMAP = `${SAI_SHA_ORIGIN}/tc/happening-event-sitemap.xml`
const SAI_SHA_RECENT_DAYS = 45
// 城市售票網公開資料（data.gov.hk），每日一個檔；康文署節目資料用嚟補返邊個廳同節目長度。
const urbtixUrl = date => `https://fs-open-1304240968.cos.ap-hongkong.myqcloud.com/prod/gprd/URBTIX_eventBatch_${date.replaceAll('-', '')}.xml`
const LCSD_EVENTS = 'https://www.lcsd.gov.hk/datagovhk/event/events.xml'
const LCSD_VENUES = 'https://www.lcsd.gov.hk/datagovhk/event/venues.xml'
const URBTIX_AHEAD_DAYS = 45
// halls：約六百座以上嘅表演廳；unlisted：康文署資料對唔到邊個廳時收唔收（收就會喺 note 註明）。
const URBTIX_VENUES = {
  香港文化中心: { area: '文化中心', halls: ['音樂廳', '大劇院'], unlisted: true },
  香港大會堂: { area: '大會堂', halls: ['音樂廳'], unlisted: false },
  東九文化中心: { area: '東九文化中心', halls: ['劇院'], unlisted: false },
  西九文化區: { area: '西九', halls: [], unlisted: true },
  高山劇場: { area: '高山劇場', halls: ['劇院', '新翼演藝廳'], unlisted: true },
  沙田大會堂: { area: '沙田大會堂', halls: ['演奏廳'], unlisted: false },
  荃灣大會堂: { area: '荃灣大會堂', halls: ['演奏廳'], unlisted: false },
  屯門大會堂: { area: '屯門大會堂', halls: ['演奏廳'], unlisted: false },
  元朗劇院: { area: '元朗劇院', halls: ['演藝廳'], unlisted: false },
  葵青劇院: { area: '葵青劇院', halls: ['演藝廳'], unlisted: false },
}
const URBTIX_SKIP = /電影|展覽|天象|講座|工作坊|訓練班|其他$/
const USER_AGENT = 'stitch-events bot (+https://github.com/mtrcow/stitch-events)'

// 只收主場館同體藝館；聯賽常規賽等細型賽事唔收（同人手清單一致）。
const KAI_TAK_VENUES = { 'kai-tak-stadium': '啟德主場館', 'kai-tak-arena': '啟德體藝館' }
const KAI_TAK_SKIP = /常規賽|regular-season|\bWTT\b/i
const KAI_TAK_CATEGORIES = { 1: 'concert', 2: 'sport' }

const entities = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' }
export function plainText(html = '') {
  // 只剷 HTML 標籤（細楷），保留標題入面嘅「<YOUNGEST>」「< SAUCIN' >」呢類字。
  return html.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
      if (!code.startsWith('#')) return entities[code.toLowerCase()] ?? entity
      const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
      return value <= 0x10ffff ? String.fromCodePoint(value) : entity
    }).replace(/\s+/g, ' ').trim()
}

const pad = value => String(value).padStart(2, '0')
function validDate(year, month, day) {
  const date = `${year}-${pad(month)}-${pad(day)}`
  const at = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date ? date : null
}
function* daysBetween(first, last) {
  for (let at = Date.parse(`${first}T00:00:00Z`); at <= Date.parse(`${last}T00:00:00Z`); at += 86_400_000) {
    yield new Date(at).toISOString().slice(0, 10)
  }
}

// 「2027年1月18至20、22至24日」「2026年12月31日及2027年1月1日」→ 日期清單；讀唔明就回傳 null。
// knownDates 畀「1月30及31日」呢類冇年份嘅寫法，喺已知日期入面搵返年份。
export function parseChineseDates(value, { knownDates } = {}) {
  const text = String(value ?? '').normalize('NFKC').replace(/\s+/g, '')
  if (!text) return null
  const token = /(?:(\d{4})年)?(?:(\d{1,2})月)?(\d{1,2})日?|(至|[-–—~])|([、,及和&])/gy
  const dates = []
  let year
  let month
  let rangeFrom = null
  let expectDate = true
  let match
  while (token.lastIndex < text.length && (match = token.exec(text))) {
    const [, y, m, d, rangeMark, listMark] = match
    if (rangeMark || listMark) {
      if (expectDate) return null
      rangeFrom = rangeMark ? dates.at(-1) : null
      expectDate = true
      continue
    }
    if (!expectDate) return null
    if (y) year = Number(y)
    if (m) month = Number(m)
    if (!month) return null
    let date
    if (year) {
      date = validDate(year, month, d)
    } else {
      date = knownDates?.find(known => known.slice(5) === `${pad(month)}-${pad(d)}`) ?? null
    }
    if (!date) return null
    if (rangeFrom) {
      if (date < rangeFrom) return null
      for (const day of daysBetween(rangeFrom, date)) if (day !== rangeFrom) dates.push(day)
      rangeFrom = null
    } else {
      dates.push(date)
    }
    expectDate = false
  }
  if (token.lastIndex !== text.length || expectDate || !dates.length) return null
  return [...new Set(dates)].sort()
}

// 啟德「時間」欄：「19:30」「20:00（開賽時間）」「12月31日 21:30\n1月1日 19:30」
// 「1月29日 15:30 | 19:30」→ { starts: Map(date → 最後一場開場時間), earlierShows }；讀唔明回傳 null。
export function parseKaiTakTimes(value, dates) {
  const starts = new Map(dates.map(date => [date, null]))
  if (value === null || value === undefined || !String(value).trim()) return { starts, earlierShows: false }
  let earlierShows = false
  for (const rawLine of String(value).normalize('NFKC').split(/\n+/)) {
    const line = rawLine.replace(/\([^)]*\)/g, ' ').trim()
    if (!line) continue
    const first = line.search(/\d{1,2}:\d{2}/)
    if (first < 0) return null
    const prefix = line.slice(0, first).replace(/[\s:：]+$/, '')
    const timesText = line.slice(first)
    let times
    const range = timesText.match(/^(\d{1,2}:\d{2})\s*(?:-|–|—|至)\s*\d{1,2}:\d{2}$/)
    if (range) {
      times = [range[1]]
    } else {
      if (!/^\d{1,2}:\d{2}(?:\s*[|｜/、,]\s*\d{1,2}:\d{2})*$/.test(timesText)) return null
      times = timesText.match(/\d{1,2}:\d{2}/g)
    }
    times = times.map(time => time.padStart(5, '0'))
    if (times.some(time => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) return null
    if (times.length > 1) earlierShows = true
    const latest = times.sort().at(-1)
    const lineDates = prefix ? parseChineseDates(prefix, { knownDates: dates }) : dates
    if (!lineDates || lineDates.some(date => !starts.has(date))) return null
    for (const date of lineDates) starts.set(date, latest)
  }
  return { starts, earlierShows }
}

// 由 Next.js 頁面嘅 self.__next_f.push([1,"..."]) 砌返原本嘅資料文字。
function nextFlightText(html) {
  let text = ''
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    text += JSON.parse(match[1])
  }
  return text
}

// 由 start（指住 { 或 [）開始搵返配對嘅括號，跳過字串入面嘅括號。
function jsonValueAt(text, start) {
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (char === '\\') index++
      else if (char === '"') inString = false
    } else if (char === '"') {
      inString = true
    } else if (char === open) {
      depth++
    } else if (char === close && --depth === 0) {
      return JSON.parse(text.slice(start, index + 1))
    }
  }
  throw new Error('Unterminated JSON value')
}

export function parseKaiTakSitemap(xml) {
  const slugs = [...xml.matchAll(/kaitaksportspark\.com\.hk\/tc\/events-tickets\/([a-z0-9-]+)(?=["<\s])/g)]
    .map(match => match[1])
  return [...new Set(slugs)].sort()
}

// 一個啟德活動頁 → 活動；唔係主場館／體藝館、細型賽事或者已完場就回傳 null。
export function parseKaiTakEvent(html, slug) {
  if (/acw_sc__v2/.test(html)) throw new Error(`Kai Tak ${slug}: anti-bot challenge page`)
  const text = nextFlightText(html)
  const at = text.indexOf(`"urlAlias":"${slug}"`)
  if (at < 0) throw new Error(`Kai Tak ${slug}: event data not found`)
  const field = name => {
    const index = text.indexOf(`"${name}":`, at)
    if (index < 0) throw new Error(`Kai Tak ${slug}: ${name} not found`)
    return jsonValueAt(text, index + name.length + 3)
  }
  const translation = field('translation')
  const venueSlugs = field('venues').map(venue => venue?.eventVenueId?.slug)
  const categoryId = field('categoryIds')[0]?.eventCategoryId?.id
  const title = plainText(translation.title ?? '')
  const venueSlug = venueSlugs.find(venue => KAI_TAK_VENUES[venue])
  if (!title || !venueSlug || KAI_TAK_SKIP.test(`${title} ${slug}`)) return null

  const dates = parseChineseDates(translation.date)
  if (!dates) throw new Error(`Kai Tak ${slug}: cannot read date "${translation.date}"`)
  const times = parseKaiTakTimes(translation.time, dates)
  const notes = []
  if (!times) notes.push('官網開場時間寫法未能自動讀取，請參閱官網')
  else if (!translation.time) notes.push('官網未列開場時間')
  else if (times.earlierShows) notes.push('另有較早場次，呢度只列每日最後一場')

  return {
    importKey: `kaitak:${slug}`,
    title,
    venue: KAI_TAK_VENUES[venueSlug],
    area: '啟德',
    category: KAI_TAK_CATEGORIES[categoryId] ?? 'show',
    shows: dates.map(date => ({ date, start: times?.starts.get(date) ?? null })),
    durationMin: null,
    source: `${KAI_TAK_ORIGIN}/tc/events-tickets/${slug}`,
    ...(notes.length ? { note: notes.join('；') } : {}),
  }
}

const AWE_CATEGORIES = [['concert', 'concert'], ['sports', 'sport'], ['special event', 'show'], ['exhibition', 'exhibition']]
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }

// 亞博列表日期：「2027年1月8日 - 10日」或者「11-13, 15-21, 23-26 Dec 2026」。
export function parseAweListDates(value) {
  const text = plainText(value)
  const english = text.match(/^([\d\s,–—-]+?)\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/)
  if (english && MONTHS[english[2].toLowerCase()]) {
    const month = MONTHS[english[2].toLowerCase()]
    const dates = []
    for (const part of english[1].split(',')) {
      const range = part.trim().match(/^(\d{1,2})(?:\s*[–—-]\s*(\d{1,2}))?$/)
      if (!range) return null
      const first = validDate(english[3], month, range[1])
      const last = validDate(english[3], month, range[2] ?? range[1])
      if (!first || !last || last < first) return null
      dates.push(...daysBetween(first, last))
    }
    return [...new Set(dates)].sort()
  }
  return parseChineseDates(text)
}

const usDate = value => {
  const [month, day, year] = value.split('/')
  return validDate(year, month, day)
}

// 亞博「即將舉行」列表（頁面連埋歷年活動，由程式按日期篩走）。
export function parseAweList(html) {
  const events = []
  const blocks = html.replace(/<!--[\s\S]*?-->/g, '').split(/<div class="event-filter-tab\b[^"]*"(?=\s+data-cat=)/).slice(1)
  for (const block of blocks) {
    const attrs = block.match(/^\s+data-cat="([^"]*)"\s+data-start="([\d/]+)"\s+data-end="([\d/]+)"/)
    const href = block.match(/class="event-filter-tab-text"\s+href="([^"]+)"/)?.[1]
    const title = plainText(block.match(/<h3>([\s\S]*?)<\/h3>/)?.[1] ?? '')
    const id = href?.match(/[?&]ebmsid=(\d+)/)?.[1]
    if (!attrs || !href || !title || !id) continue
    const startDate = usDate(attrs[2])
    const endDate = usDate(attrs[3])
    if (!startDate || !endDate || endDate < startDate) continue
    const cats = attrs[1].toLowerCase().split('|')
    events.push({
      id,
      title,
      category: AWE_CATEGORIES.find(([name]) => cats.includes(name))?.[1] ?? null,
      startDate,
      endDate,
      dateText: plainText(block.match(/class=['"]event-filter-tab-date['"]>([\s\S]*?)<\/div>/)?.[1] ?? ''),
      location: plainText(block.match(/class="event-filter-tab-location">([\s\S]*?)<\/div>/)?.[1] ?? ''),
      url: new URL(href.replace(/ /g, '%20'), AWE_ORIGIN).href,
    })
  }
  return events
}

// 亞博活動頁「日期及時間」→ [{ date, start, end }]（官方月曆連結入面嘅開始／結束時間）。
export function parseAweDetail(html) {
  const section = html.match(/id=['"]date-and-times['"]([\s\S]*?)(?:detail-inner-main-items-location|<\/section>)/)?.[1] ?? ''
  const slots = new Map()
  for (const [, date, start, endDate, end] of section.matchAll(/startDate=(\d{4}-\d{2}-\d{2})[ +T](\d{2}:\d{2})&(?:amp;)?endDate=(\d{4}-\d{2}-\d{2})[ +T](\d{2}:\d{2})/g)) {
    slots.set(`${date} ${start}`, { date, start, endDate, end })
  }
  return [...slots.values()].sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
}

const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

function aweVenue(location) {
  if (/AsiaWorld-Arena/i.test(location)) return '亞博館 AsiaWorld-Arena'
  return location ? `亞博館 ${location}` : '亞博館'
}

// 列表項目＋活動頁時間 → 活動；活動頁冇時間就用列表日期，開場時間寫 null。
export function buildAweEvent(item, slots) {
  const inRange = (slots ?? []).filter(slot => slot.date >= item.startDate && slot.date <= item.endDate)
  const span = inRange.length === 1 && inRange[0].endDate > inRange[0].date ? inRange[0] : null
  const notes = []
  let shows
  let durationMin = null
  if (span) {
    // 官網只寫成段時間（例如 1月7日 07:30 至 1月10日 22:00），唔知每日幾點，逐日寫 null。
    const last = span.endDate < item.endDate ? item.endDate : span.endDate
    shows = [...daysBetween(span.date, last)].map(date => ({ date, start: null }))
    const md = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`
    notes.push(`亞博官網只列整段活動時間：${md(span.date)} ${span.start} 至 ${md(span.endDate)} ${span.end}`)
  } else if (inRange.some(slot => slot.endDate !== slot.date)) {
    shows = [...new Set(inRange.map(slot => slot.date))].map(date => ({ date, start: null }))
    notes.push('亞博官網未列每日開場時間')
  } else if (inRange.length) {
    const byDate = new Map()
    let earlierShows = false
    for (const slot of inRange) {
      if (byDate.has(slot.date)) earlierShows = true
      byDate.set(slot.date, slot) // 排咗序，留低每日最後一場
    }
    shows = [...byDate.values()].map(({ date, start }) => ({ date, start: start === '00:00' ? null : start }))
    const durations = [...byDate.values()].map(({ start, end }) => (
      start !== '00:00' ? minutes(end) - minutes(start) : 0))
    if (durations.every(duration => duration > 0 && duration === durations[0])) durationMin = durations[0]
    if (earlierShows) notes.push('另有較早場次，呢度只列每日最後一場')
    if (shows.some(show => show.start === null)) notes.push('亞博官網未列開場時間')
  } else {
    const dates = parseAweListDates(item.dateText)
    const listed = dates && dates[0] === item.startDate && dates.at(-1) === item.endDate ? dates
      : item.startDate === item.endDate ? [item.startDate] : null
    if (!listed) return null
    shows = listed.map(date => ({ date, start: null }))
    notes.push('亞博官網未列開場時間')
  }
  const slug = item.url.match(/\/events\/([^/?]+)/)?.[1]?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return {
    importKey: `awe:${item.id}`,
    title: item.title,
    venue: aweVenue(item.location),
    area: '機場',
    category: item.category,
    shows,
    durationMin,
    source: item.url,
    ...(notes.length ? { note: notes.join('；') } : {}),
    ...(slug ? { suggestedId: `awe-${slug}` } : {}),
  }
}

const saiShaSlugs = text => [...text.matchAll(/goparksaisha\.hk\/(?:tc|en|sc)\/happening-event\/([^/"<\s]+)\//g)]
  .map(match => match[1].toLowerCase())

// 西沙「活動」列表：演唱會同商場推廣撈埋一齊，之後逐頁按場地篩選。
export function parseSaiShaList(html) {
  return [...new Set(saiShaSlugs(html))]
}

// sitemap 入面由 since（YYYY-MM-DD）起更新過嘅活動頁，補返列表未必有列嘅新活動。
export function parseSaiShaSitemap(xml, since) {
  const slugs = []
  for (const [, entry] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const modified = entry.match(/<lastmod>(\d{4}-\d{2}-\d{2})/)?.[1]
    if (modified && modified >= since) slugs.push(...saiShaSlugs(entry.match(/<loc>[^<]*<\/loc>/)?.[0] ?? ''))
  }
  return [...new Set(slugs)]
}

// 西沙時間欄：「2026.11.22 (星期日)／18:00」「2026.12.19-20／19:00 (12.19) | 16:00 (12.20)」
// 「2025.10.18 - 19:00 ; 2025.10.19 - 16:00」「16:30 & 20:00」；讀唔明回傳 null。
export function parseSaiShaTimes(lines) {
  const starts = new Map()
  let current = []
  let earlierShows = false
  const setStart = (dates, times) => {
    if (times.length > 1) earlierShows = true
    const latest = times.map(time => time.padStart(5, '0')).sort().at(-1)
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(latest)) return false
    for (const date of dates) {
      const previous = starts.get(date)
      if (previous) earlierShows = true
      if (!previous || latest > previous) starts.set(date, latest)
    }
    return true
  }
  const timeList = /^\d{1,2}:\d{2}(?:\s*[&|、,/]\s*\d{1,2}:\d{2})*$/
  for (const raw of lines.flatMap(line => line.normalize('NFKC').split(';'))) {
    let line = raw.replace(/\((?:星期|週)?[一二三四五六日天\d]?(?:[、,&-](?:星期|週)?[一二三四五六日天])*\)/g, ' ')
      .replace(/\s+/g, ' ').trim()
    if (!line) continue
    const dated = line.match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\s*[-–—至]\s*(?:(?:(\d{4})\.)?(\d{1,2})\.)?(\d{1,2})(?![\d:.]))?/)
    if (dated) {
      const [, year, month, day, lastYear, lastMonth, lastDay] = dated
      const first = validDate(year, month, day)
      const last = lastDay ? validDate(lastYear ?? year, lastMonth ?? month, lastDay) : first
      if (!first || !last || last < first) return null
      current = [...daysBetween(first, last)]
      if (current.length > 31) return null
      for (const date of current) if (!starts.has(date)) starts.set(date, null)
      line = line.slice(dated[0].length).replace(/^\s*[-–—]?\s*/, '')
      if (!line) continue
    }
    if (!current.length) return null
    if (timeList.test(line)) {
      if (!setStart(current, line.match(/\d{1,2}:\d{2}/g))) return null
      continue
    }
    for (const part of line.split('|')) {
      const own = part.trim().match(/^(\d{1,2}:\d{2}(?:\s*[&、,/]\s*\d{1,2}:\d{2})*)\s*\((\d{1,2})\.(\d{1,2})\)$/)
      const date = own && current.find(day => day.slice(5) === `${pad(own[2])}-${pad(own[3])}`)
      if (!date || !setStart([date], own[1].match(/\d{1,2}:\d{2}/g))) return null
    }
  }
  return starts.size ? { starts, earlierShows } : null
}

// 一個西沙活動頁 → 活動；唔係安盛創夢館（演唱會場地）就回傳 null。
export function parseSaiShaEvent(html, slug) {
  const title = plainText(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '')
  if (!title || !html.includes('details-meta-wrapper')) throw new Error(`Sai Sha ${slug}: event data not found`)
  const value = icon => html.match(new RegExp(`<div class="${icon}"></div>\\s*<div class="value">([\\s\\S]*?)</div><!-- \\.value-->`))?.[1] ?? ''
  if (!/安盛創夢館/.test(plainText(value('icon-location')))) return null
  const lines = value('icon-time').split(/<\/p>|<br\s*\/?>/).map(plainText).filter(Boolean)
  const times = parseSaiShaTimes(lines)
  if (!times) throw new Error(`Sai Sha ${slug}: cannot read date "${lines.join(' / ')}"`)
  const shows = [...times.starts].map(([date, start]) => ({ date, start })).sort((a, b) => a.date.localeCompare(b.date))
  const notes = []
  if (times.earlierShows) notes.push('另有較早場次，呢度只列每日最後一場')
  if (shows.some(show => show.start === null)) notes.push('官網未列開場時間')
  return {
    importKey: `saisha:${slug}`,
    title,
    venue: '西沙 GO PARK 安盛創夢館',
    area: '西沙',
    category: 'concert',
    shows,
    durationMin: null,
    source: `${SAI_SHA_ORIGIN}/tc/happening-event/${slug}/`,
    ...(notes.length ? { note: notes.join('；') } : {}),
  }
}

const xmlField = (xml, name) => plainText(xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1') ?? '')

export function parseUrbtix(xml) {
  return [...xml.matchAll(/<EVENT>([\s\S]*?)<\/EVENT>/g)].map(([, event]) => {
    const category = name => xmlField(event.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '', 'TC')
    return {
      code: xmlField(event, 'EVENT_CODE'),
      title: xmlField(event, 'EVENT_TC'),
      venue: xmlField(event, 'VENUE_TC'),
      category: category('MAIN_CAT'),
      subCategory: category('SUB_CAT'),
      url: event.match(/<REFERENCE_LINK>(https:\/\/www\.urbtix\.hk\/event-detail\/\d+)</)?.[1] ?? 'https://www.urbtix.hk/',
      times: [...new Set([...event.matchAll(/<PERFORMANCE_DATETIME>(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/g)].map(match => match[1]))].sort(),
    }
  })
}

// 「演出全長約2小時30分鐘，包括中場休息15分鐘」→ 150；另加中場或者讀唔明就回傳 null。
export function parseLcsdDuration(value) {
  const text = value.normalize('NFKC').replace(/\s+/g, '')
  if (/另[設加有]|不包括|至|[-–—~]|小時.*小時/.test(text)) return null
  const match = text.match(/^(?:(?:節目|演出|音樂會|全劇|全場)?(?:全長|長度?)?(?:為|:)?)?(?:大?約)?長?(?:(\d+)小時)?(?:(\d+)分鐘?)?(?:$|[,，。、(（])/)
  const total = match ? Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0) : 0
  return total >= 20 && total <= 360 ? total : null
}

// 康文署節目 →「場館|日期 時間」對應邊個廳、節目名同長度。
export function parseLcsdHalls(eventsXml, venuesXml) {
  const venues = new Map([...venuesXml.matchAll(/<venue id="(\d+)">([\s\S]*?)<\/venue>/g)].map(([, id, body]) => [id, xmlField(body, 'venuec')]))
  const halls = new Map()
  for (const [, event] of eventsXml.matchAll(/<event id="[^"]*">([\s\S]*?)<\/event>/g)) {
    const place = venues.get(xmlField(event, 'venueid'))?.normalize('NFKC').match(/^(.+?)\s*\((.+)\)$/)
    if (!place) continue
    const entry = { hall: place[2], title: xmlField(event, 'titlec'), durationMin: parseLcsdDuration(xmlField(event, 'progtimec')) }
    for (const [, day, month, year, time] of (xmlField(event, 'predateC') || xmlField(event, 'predatec')).normalize('NFKC')
      .matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s*\([^)]*\))?\s+(\d{1,2}:\d{2})/g)) {
      const date = validDate(year, month, day)
      if (!date) continue
      const key = `${place[1]}|${date} ${time.padStart(5, '0')}`
      halls.set(key, [...(halls.get(key) ?? []), entry])
    }
  }
  return halls
}

// 一個售票網節目 → 活動；細場、展覽、電影、一日三場以上嘅連續節目就回傳 null。
export function buildUrbtixEvent(item, halls) {
  const place = URBTIX_VENUES[item.venue]
  if (!place || !item.code || !item.title || !item.times.length) return null
  if (URBTIX_SKIP.test(item.category) || URBTIX_SKIP.test(item.subCategory) || /工作坊|講座/.test(item.title)) return null
  const perDay = Map.groupBy(item.times, time => time.slice(0, 10))
  if ([...perDay.values()].some(times => times.length > 2)) return null
  const tokens = titleTokens(item.title)
  // 同一場館同日同時間，節目名都要對得上先當係同一個節目；有幾個就揀最似嗰個。
  const bare = title => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const similarity = title => {
    const [ours, theirs] = [bare(item.title), bare(title)]
    if (theirs.length >= 3 && (ours.includes(theirs) || theirs.includes(ours))) return 1
    const words = [...titleTokens(title)]
    return words.length ? words.filter(token => tokens.has(token)).length / Math.min(words.length, tokens.size || 1) : 0
  }
  const matches = item.times.flatMap(time => {
    const scored = (halls.get(`${item.venue}|${time}`) ?? []).map(entry => ({ ...entry, score: similarity(entry.title) }))
    const best = Math.max(0, ...scored.map(entry => entry.score))
    return best >= 0.2 ? scored.filter(entry => entry.score === best) : []
  })
  const names = [...new Set(matches.map(entry => entry.hall))]
  const hall = names.length === 1 ? names[0] : null
  if (hall ? !place.halls.includes(hall) : !place.unlisted) return null
  const durations = [...new Set(matches.map(entry => entry.durationMin))]
  return {
    importKey: `urbtix:${item.code}`,
    title: item.title,
    venue: hall ? `${item.venue} ${hall}` : item.venue,
    area: place.area,
    category: item.category === '流行音樂會' ? 'concert' : 'show',
    shows: item.times.map(time => ({ date: time.slice(0, 10), start: time.slice(11) === '00:00' || time.slice(11) === '23:59' ? null : time.slice(11) })),
    durationMin: hall && durations.length === 1 ? durations[0] : null,
    source: item.url,
    ...(hall ? {} : { note: '官方資料未列明哪個廳，人數可能較少' }),
  }
}

// 用嚟對返人手加過、但冇 importKey 嘅活動（例如 BABYMONSTER 兩邊寫法唔同）。
const STOP_WORDS = new Set(['concert', 'tour', 'live', 'hong', 'kong', 'world', 'asia', 'the', 'and', 'presents',
  '2026', '2027', '2028', 'fan', 'meeting', '香港', '演唱', '唱會', '巡迴', '呈獻'])
function titleTokens(title) {
  const text = title.normalize('NFKC').toLowerCase()
  const tokens = new Set((text.match(/[a-z0-9]{3,}/g) ?? []).filter(word => !STOP_WORDS.has(word)))
  for (const run of text.match(/[\u3400-\u9fff]{2,}/g) ?? []) {
    for (let index = 0; index < run.length - 1; index++) {
      const pair = run.slice(index, index + 2)
      if (!STOP_WORDS.has(pair)) tokens.add(pair)
    }
  }
  return tokens
}

const venueGroup = event => event.importKey?.startsWith('urbtix:') ? 'urbtix' : /啟德/.test(`${event.venue} ${event.area}`) ? 'kaitak'
  : /亞博|AsiaWorld/i.test(`${event.venue} ${event.area}`) ? 'awe'
    : /西沙|GO PARK/i.test(`${event.venue} ${event.area}`) ? 'saisha' : null
const lastDate = event => event.shows.map(show => show.date).sort().at(-1) ?? ''

function matchesExisting(existing, imported) {
  if (existing.importKey) return existing.importKey === imported.importKey
  const group = imported.importKey.split(':')[0]
  if (venueGroup(existing) !== group) return false
  if (group === 'kaitak') {
    const slug = existing.source?.match(/\/events-tickets\/([a-z0-9-]+)/)?.[1]
    return slug !== undefined && `kaitak:${slug}` === imported.importKey
  }
  if (group === 'saisha') return `saisha:${saiShaSlugs(existing.source ?? '')[0]}` === imported.importKey
  const dates = new Set(imported.shows.map(show => show.date))
  if (!existing.shows.some(show => dates.has(show.date))) return false
  const tokens = titleTokens(imported.title)
  return [...titleTokens(existing.title)].some(token => tokens.has(token))
}

// existing：events.json 現有活動；imported：今次讀到嘅活動（partial = 只得列表資料）；
// okSources：成功讀完嘅來源，佢哋搵唔到嘅自動活動先會刪走。
export function mergeEvents(existing, imported, { today, okSources, unresolvedKeys = new Set() }) {
  const remaining = [...existing]
  const result = []
  for (const event of imported) {
    const index = remaining.findIndex(entry => matchesExisting(entry, event))
    const previous = index >= 0 ? remaining.splice(index, 1)[0] : null
    if (event.partial && previous) {
      result.push(previous)
      continue
    }
    if (!event.shows.length) continue
    const { partial, suggestedId, ...fields } = event
    const id = previous?.id ?? suggestedId ?? event.importKey.replace(':', '-').replace(/[^a-z0-9-]+/gi, '-')
    // 已有嘅活動保留原本（人手整理過、較短）嘅標題，其餘資料跟官網。
    result.push({ id, ...fields, title: previous?.title ?? fields.title, importKey: event.importKey })
  }
  for (const entry of remaining) {
    if (lastDate(entry) < today) continue
    const source = entry.importKey?.split(':')[0]
    if (source && okSources.has(source) && !unresolvedKeys.has(entry.importKey)) continue
    result.push(entry)
  }
  const ids = new Set()
  for (const entry of result) {
    let id = entry.id
    for (let suffix = 2; ids.has(id); suffix++) id = `${entry.id}-${suffix}`
    entry.id = id
    ids.add(id)
  }
  return result.sort((a, b) => (a.shows[0]?.date ?? '').localeCompare(b.shows[0]?.date ?? '')
    || a.title.localeCompare(b.title))
}

async function fetchText(url, { delayMs }) {
  if (delayMs) await sleep(delayMs)
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-HK,zh;q=0.9' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw Object.assign(new Error(`${url}: HTTP ${response.status}`), { status: response.status })
  return response.text()
}

// 同一個網站每次隔 2 秒先讀下一頁；唔同網站可以同時讀。
function politeLoader() {
  const visited = new Set()
  return url => {
    const site = new URL(url).hostname.replace(/^www\./, '')
    const delayMs = visited.has(site) ? 2_000 : 0
    visited.add(site)
    return fetchText(url, { delayMs })
  }
}

async function importKaiTak(load, today, log) {
  const slugs = parseKaiTakSitemap(await load(KAI_TAK_SITEMAP))
  if (!slugs.length) throw new Error('Kai Tak sitemap has no events')
  const events = []
  const unresolved = new Set()
  for (const slug of slugs) {
    try {
      const event = parseKaiTakEvent(await load(`${KAI_TAK_ORIGIN}/tc/events-tickets/${slug}`), slug)
      if (event && lastDate(event) >= today) events.push(event)
    } catch (error) {
      log(`  skipped: ${error.message}`)
      unresolved.add(`kaitak:${slug}`)
      events.push({ importKey: `kaitak:${slug}`, partial: true, title: '', shows: [] })
    }
  }
  if (unresolved.size > slugs.length / 2) throw new Error(`Kai Tak: ${unresolved.size}/${slugs.length} pages failed`)
  return { events, unresolved }
}

async function importAwe(load, today, log) {
  const items = parseAweList(await load(AWE_LIST))
  if (!items.length) throw new Error('AsiaWorld-Expo list has no events')
  const events = []
  const unresolved = new Set()
  let failures = 0
  const upcoming = items.filter(item => item.category && item.endDate >= today)
  for (const item of upcoming) {
    let slots = null
    try {
      slots = parseAweDetail(await load(item.url))
    } catch (error) {
      failures++
      log(`  detail failed: ${error.message}`)
    }
    const event = buildAweEvent(item, slots)
    if (!event) {
      log(`  skipped AWE ${item.id}: cannot read dates "${item.dateText}"`)
      unresolved.add(`awe:${item.id}`)
      continue
    }
    events.push(slots === null ? { ...event, partial: true } : event)
  }
  if (failures > upcoming.length / 2) throw new Error(`AsiaWorld-Expo: ${failures}/${upcoming.length} pages failed`)
  return { events: events.filter(event => lastDate(event) >= today), unresolved }
}

async function importSaiSha(load, today, log, existing) {
  const listed = parseSaiShaList(await load(SAI_SHA_LIST))
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - SAI_SHA_RECENT_DAYS * 86_400_000).toISOString().slice(0, 10)
  const recent = parseSaiShaSitemap(await load(SAI_SHA_SITEMAP), since)
  if (!listed.length || !recent.length) throw new Error('Sai Sha list or sitemap has no events')
  // 已收錄而未完場嘅活動一定再讀，免得頁面耐咗冇更新就當係取消。
  const known = existing.filter(event => venueGroup(event) === 'saisha').flatMap(event => saiShaSlugs(event.source ?? ''))
  const slugs = [...new Set([...known, ...listed, ...recent])]
  const events = []
  const unresolved = new Set()
  for (const slug of slugs) {
    try {
      const event = parseSaiShaEvent(await load(`${SAI_SHA_ORIGIN}/tc/happening-event/${slug}/`), slug)
      if (event && lastDate(event) >= today) events.push(event)
    } catch (error) {
      log(`  skipped: ${error.message}`)
      if (error.status === 404 || error.status === 410) continue // 官網已刪走
      unresolved.add(`saisha:${slug}`)
    }
  }
  if (unresolved.size > slugs.length / 2) throw new Error(`Sai Sha: ${unresolved.size}/${slugs.length} pages failed`)
  return { events, unresolved }
}

const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

async function importUrbtix(load, today, log) {
  let xml
  // 朝早當日個檔可能未出，就用前一兩日嗰份。
  for (const back of [0, 1, 2]) {
    try {
      xml = await load(urbtixUrl(shiftDate(today, -back)))
      break
    } catch (error) {
      if (back === 2) throw error
    }
  }
  const items = parseUrbtix(xml)
  if (!items.length) throw new Error('URBTIX file has no events')
  // 冇廳嘅資料就分唔到大場細場，所以康文署讀唔到就成個來源當失敗，保留舊清單。
  const halls = parseLcsdHalls(await load(LCSD_EVENTS), await load(LCSD_VENUES))
  if (!halls.size) throw new Error('LCSD programme data has no halls')
  const until = shiftDate(today, URBTIX_AHEAD_DAYS)
  const events = items
    .map(item => ({ ...item, times: item.times.filter(time => time.slice(0, 10) >= today) }))
    .filter(item => item.times[0]?.slice(0, 10) <= until)
    .map(item => buildUrbtixEvent(item, halls)).filter(Boolean)
  return { events, unresolved: new Set() }
}

const hkDate = now => new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)

export async function updateVenues({
  load = politeLoader(),
  output = new URL('../events.json', import.meta.url),
  now = new Date(),
  log = message => console.error(message),
} = {}) {
  const file = JSON.parse(await readFile(output, 'utf8'))
  const today = hkDate(now)
  const importers = { kaitak: importKaiTak, awe: importAwe, saisha: importSaiSha, urbtix: importUrbtix }
  const imported = []
  const okSources = new Set()
  const unresolvedKeys = new Set()
  const failures = []
  const names = Object.keys(importers)
  const results = await Promise.allSettled(names.map(name => importers[name](load, today, log, file.events)))
  for (const [index, name] of names.entries()) {
    try {
      if (results[index].status === 'rejected') throw results[index].reason
      const { events, unresolved } = results[index].value
      const previousCount = file.events.filter(event => venueGroup(event) === name && lastDate(event) >= today).length
      const found = events.filter(event => !event.partial).length
      // 西沙可以真係冇演唱會排期，所以只靠 importSaiSha 自己檢查網頁格式。
      if (name !== 'saisha' && (found === 0 || found < previousCount * 0.3)) {
        throw new Error(`${name} safety check failed: ${found} events (previously ${previousCount})`)
      }
      imported.push(...events)
      unresolved.forEach(key => unresolvedKeys.add(key))
      okSources.add(name)
    } catch (error) {
      failures.push(error.message)
    }
  }

  const events = mergeEvents(file.events, imported, { today, okSources, unresolvedKeys })
  const counts = Object.fromEntries(Object.keys(importers).map(name => [name, events.filter(event => venueGroup(event) === name).length]))
  if (JSON.stringify(events) !== JSON.stringify(file.events)) {
    const next = {
      ...file,
      updated: today,
      note: '啟德主場館、啟德體藝館、亞博同西沙 GO PARK 嘅活動每日由程式讀取官方網站自動更新，文化中心、大會堂等表演場地讀取城市售票網同康文署公開資料（scripts/fetch-venues.mjs）；其他場館由人手整理。只抄活動名、日期、開場時間、場地等基本資料；start 為 null 代表官方未公佈時間；durationMin 為 null 代表官方未公佈片長。會展活動由每日自動程式另外整理。',
      events,
    }
    const temporary = new URL(`${output.href}.${process.pid}.tmp`)
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`)
      await rename(temporary, output)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  return { counts, failures }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { counts, failures } = await updateVenues()
    console.log(`events.json: Kai Tak ${counts.kaitak}, AsiaWorld-Expo ${counts.awe}, Sai Sha ${counts.saisha}, URBTIX halls ${counts.urbtix} current events`)
    for (const failure of failures) console.error(`FAILED: ${failure}`)
    if (failures.length) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
