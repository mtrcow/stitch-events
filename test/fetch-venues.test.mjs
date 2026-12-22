import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  buildAweEvent, mergeEvents, parseAweDetail, parseAweList, parseAweListDates, parseChineseDates,
  parseKaiTakEvent, parseKaiTakSitemap, parseKaiTakTimes,
  parseSaiShaEvent, parseSaiShaList, parseSaiShaSitemap, parseSaiShaTimes, updateVenues,
} from '../scripts/fetch-venues.mjs'

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const [sitemap, disney, aaronKwok, nbl, brunoMars, aweList, mirror, hyrox, rainbow, babymonster, yesung, mallShow] = await Promise.all([
  'kaitak_sitemap.xml', 'kaitak_disney.html', 'kaitak_aaron_kwok.html', 'kaitak_nbl.html', 'kaitak_bruno_mars.html',
  'awe_list.html', 'awe_mirror.html', 'awe_hyrox.html', 'awe_rainbow_gala.html', 'awe_babymonster.html',
  'saisha_yesung.html', 'saisha_mall_show.html',
].map(fixture))
const slugs = {
  disney: 'disney-on-ice-presents-lets-dance',
  aaronKwok: 'fwd-insurance-presents-aaron-kwok-iconic-moment-live-in-kai-tak-26-27',
  nbl: '2026-2027-nbl-regular-season-game',
  brunoMars: 'bruno-mars-the-romantic-tour',
  yesung: '2026-yesung-10th-anniversary-tour-about-the-things-we-called-ordinary-in-hong-kong',
  mallShow: 'holiday-stage-spectacle',
}
const dates = shows => shows.map(show => show.date)

test('reads Kai Tak official date wording', () => {
  assert.deepEqual(parseChineseDates('2027年5月28至30日'), ['2027-05-28', '2027-05-29', '2027-05-30'])
  assert.deepEqual(parseChineseDates('2027年5月7、8、11及12日'), ['2027-05-07', '2027-05-08', '2027-05-11', '2027-05-12'])
  assert.deepEqual(parseChineseDates('2026年12月31日及2027年1月1日'), ['2026-12-31', '2027-01-01'])
  assert.deepEqual(parseChineseDates('2027年1月18至20、22至24日'),
    ['2027-01-18', '2027-01-19', '2027-01-20', '2027-01-22', '2027-01-23', '2027-01-24'])
  assert.deepEqual(parseChineseDates('2026年12月21、23、26日、2027年1月2、5及7日'),
    ['2026-12-21', '2026-12-23', '2026-12-26', '2027-01-02', '2027-01-05', '2027-01-07'])
  assert.deepEqual(parseChineseDates('2027年1月8日 - 10日'), ['2027-01-08', '2027-01-09', '2027-01-10'])
  // 官網打錯字、冇年份、唔存在嘅日子：唔估，回傳 null。
  assert.equal(parseChineseDates('2026年12月2日至2027月1月3日'), null)
  assert.equal(parseChineseDates('1月3日'), null)
  assert.equal(parseChineseDates('2027年2月29日'), null)
  assert.equal(parseChineseDates('2026年8月22日至2027年1月'), null)
  assert.equal(parseChineseDates(null), null)
})

test('reads Kai Tak start times per date, keeping the last show of each day', () => {
  const twoDays = ['2026-12-31', '2027-01-01']
  assert.deepEqual([...parseKaiTakTimes('12月31日 21:30\n1月1日 19:30', twoDays).starts],
    [['2026-12-31', '21:30'], ['2027-01-01', '19:30']])
  assert.deepEqual([...parseKaiTakTimes('20:00（開賽時間）', twoDays).starts],
    [['2026-12-31', '20:00'], ['2027-01-01', '20:00']])
  assert.deepEqual([...parseKaiTakTimes(null, twoDays).starts], [['2026-12-31', null], ['2027-01-01', null]])
  const disneyDays = ['2027-01-29', '2027-01-30', '2027-01-31']
  const result = parseKaiTakTimes('1月29日 15:30 | 19:30\n1月30及31日 11:30 | 15:30 | 19:30', disneyDays)
  assert.equal(result.earlierShows, true)
  assert.deepEqual([...result.starts.values()], ['19:30', '19:30', '19:30'])
  assert.equal(parseKaiTakTimes('2月1日 19:30', twoDays), null)
  assert.equal(parseKaiTakTimes('開場時間稍後公佈 19:30', twoDays), null)
})

test('lists Kai Tak event pages from the sitemap', () => {
  const found = parseKaiTakSitemap(sitemap)
  assert.equal(found.length, 12)
  assert.ok(found.includes(slugs.disney))
  assert.ok(!found.some(slug => slug.includes('/')))
})

test('parses Kai Tak event pages and skips regular-season league games', () => {
  assert.deepEqual(parseKaiTakEvent(aaronKwok, slugs.aaronKwok), {
    importKey: `kaitak:${slugs.aaronKwok}`,
    title: 'FWD 富衛保險 呈獻 郭富城 ICONIC MOMENT 啟德跨年演唱會26/27',
    venue: '啟德主場館',
    area: '啟德',
    category: 'concert',
    shows: [{ date: '2026-12-31', start: '21:30' }, { date: '2027-01-01', start: '19:30' }],
    durationMin: null,
    source: `https://kaitaksportspark.com.hk/tc/events-tickets/${slugs.aaronKwok}`,
  })
  const iceShow = parseKaiTakEvent(disney, slugs.disney)
  assert.equal(iceShow.venue, '啟德體藝館')
  assert.equal(iceShow.category, 'show')
  assert.match(iceShow.note, /較早場次/)
  const bruno = parseKaiTakEvent(brunoMars, slugs.brunoMars)
  assert.ok(bruno.shows.every(show => show.start === null))
  assert.equal(bruno.note, '官網未列開場時間')
  assert.equal(parseKaiTakEvent(nbl, slugs.nbl), null)
  assert.throws(() => parseKaiTakEvent('<script>var arg1="acw_sc__v2"</script>', slugs.disney), /anti-bot/)
  assert.throws(() => parseKaiTakEvent(disney, 'another-event'), /not found/)
})

test('parses the AsiaWorld-Expo list, including past rows and categories', () => {
  const items = parseAweList(aweList)
  assert.equal(items.length, 30)
  const young = items.find(item => item.id === '27376')
  assert.equal(young.title, 'Young K Solo Tour <YOUNGEST> in HONG KONG')
  assert.equal(young.category, 'concert')
  assert.equal(young.location, '3號展館')
  assert.equal(items.find(item => item.id === '24489').category, null) // 考試唔收
  assert.equal(items.find(item => item.id === '27728').category, 'show')
  assert.equal(items.find(item => item.id === '24243').category, 'sport')
  assert.deepEqual(parseAweListDates('11-13, 15-21, 23-26 Dec 2026').length, 14)
  assert.ok(!parseAweListDates('11-13, 15-21, 23-26 Dec 2026').includes('2026-12-14'))
})

test('builds AsiaWorld-Expo events from detail page times', () => {
  const items = new Map(parseAweList(aweList).map(item => [item.id, item]))
  const mirrorEvent = buildAweEvent(items.get('25540'), parseAweDetail(mirror))
  assert.equal(mirrorEvent.venue, '亞博館 AsiaWorld-Arena')
  assert.ok(!dates(mirrorEvent.shows).includes('2026-12-14'))
  assert.deepEqual(mirrorEvent.shows.find(show => show.date === '2026-12-24'), { date: '2026-12-24', start: '21:30' })
  assert.equal(mirrorEvent.durationMin, null) // 官網結束時間同開場一樣 = 冇公佈

  const gala = buildAweEvent(items.get('25039'), parseAweDetail(rainbow))
  assert.deepEqual(gala.shows, [{ date: '2026-12-25', start: '12:00' }, { date: '2026-12-26', start: '12:00' }])
  assert.equal(gala.durationMin, 420)
  assert.equal(gala.category, 'exhibition')

  const babyMonster = buildAweEvent(items.get('26517'), parseAweDetail(babymonster))
  assert.deepEqual(babyMonster.shows.map(show => show.start), ['20:00', '18:00', '18:00'])

  const race = buildAweEvent(items.get('27728'), parseAweDetail(hyrox))
  assert.deepEqual(race.shows, ['2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10'].map(date => ({ date, start: null })))
  assert.match(race.note, /1月7日 07:30 至 1月10日 22:00/)
})

test('falls back to list dates without inventing times or gap days', () => {
  const items = new Map(parseAweList(aweList).map(item => [item.id, item]))
  const fallback = buildAweEvent(items.get('25540'), null)
  assert.equal(fallback.shows.length, 14)
  assert.ok(fallback.shows.every(show => show.start === null))
  assert.equal(buildAweEvent({ ...items.get('25540'), dateText: 'Mid December' }, null), null)
})

const hand = (id, venue, title, showDates, extra = {}) => ({
  id, title, venue, area: '', category: 'concert',
  shows: showDates.map(date => ({ date, start: null })), durationMin: null, source: 'https://example.com', ...extra,
})

test('reads Sai Sha start times in every official wording', () => {
  const read = (...lines) => { const result = parseSaiShaTimes(lines); return result && [...result.starts] }
  assert.deepEqual(read('2026.11.22 (星期日)', '18:00'), [['2026-11-22', '18:00']])
  assert.deepEqual(read('2026.06.27 (星期6)', '18:00'), [['2026-06-27', '18:00']])
  assert.deepEqual(read('2026.12.19-20 (星期六、日)', '19:00 (12.19) | 16:00 (12.20)'), [['2026-12-19', '19:00'], ['2026-12-20', '16:00']])
  assert.deepEqual(read('2025.10.18 - 19:00 (星期六) ; 2025.10.19 - 16:00 (星期日)'), [['2025-10-18', '19:00'], ['2025-10-19', '16:00']])
  assert.deepEqual(read('2026.04.19 (星期日)', '17:00', '2026.04.20 (星期一)', '20:00'), [['2026-04-19', '17:00'], ['2026-04-20', '20:00']])
  assert.deepEqual(read('2026.12.31 - 2027.1.1'), [['2026-12-31', null], ['2027-01-01', null]])
  assert.deepEqual(parseSaiShaTimes(['2026.03.28 (星期六)', '16:30 & 20:00']), { starts: new Map([['2026-03-28', '20:00']]), earlierShows: true })
  for (const bad of [[], ['18:00'], ['2026.2.30', '18:00'], ['2026.12.19', '晚上八點'], ['2026.12.19', '25:00'], ['2026.12.19', '19:00 (12.21)']]) {
    assert.equal(parseSaiShaTimes(bad), null)
  }
})

test('parses Sai Sha concerts and skips mall promotions', () => {
  assert.deepEqual(parseSaiShaEvent(yesung, slugs.yesung), {
    importKey: `saisha:${slugs.yesung}`,
    title: '2026 YESUNG 10TH ANNIVERSARY TOUR - ABOUT THE THINGS WE CALLED ORDINARY IN HONG KONG',
    venue: '西沙 GO PARK 安盛創夢館',
    area: '西沙',
    category: 'concert',
    shows: [{ date: '2026-12-19', start: '19:00' }, { date: '2026-12-20', start: '16:00' }],
    durationMin: null,
    source: `https://www.goparksaisha.hk/tc/happening-event/${slugs.yesung}/`,
  })
  assert.equal(parseSaiShaEvent(mallShow, slugs.mallShow), null)
  assert.throws(() => parseSaiShaEvent('<title>Just a moment...</title>', 'x'), /event data not found/)
  assert.deepEqual(parseSaiShaList('<a href="https://www.goparksaisha.hk/tc/happening-event/a/"></a><a href="https://www.goparksaisha.hk/tc/happening-event/a/">'), ['a'])
  const row = (slug, date) => `<url><loc>https://www.goparksaisha.hk/tc/happening-event/${slug}/</loc><lastmod>${date}T00:00:00+00:00</lastmod></url>`
  assert.deepEqual(parseSaiShaSitemap(row('new', '2026-12-01') + row('old', '2026-01-01'), '2026-11-06'), ['new'])
})

test('Sai Sha: drops cancelled concerts, keeps unreadable ones, accepts an empty schedule', async t => {
  const auto = (slug, fields) => hand(`saisha-${slug}`, '西沙 GO PARK 安盛創夢館', slug, ['2027-03-01'],
    { importKey: `saisha:${slug}`, source: `https://www.goparksaisha.hk/tc/happening-event/${slug}/`, ...fields })
  const run = async (events, options) => {
    const output = await eventsFile(t, events)
    const result = await updateVenues({ output, load: fakeSite(options), now: new Date('2026-12-18T00:00:00Z'), log: () => {} })
    return { result, sai: JSON.parse(await readFile(output, 'utf8')).events.filter(event => event.area === '西沙' || /西沙/.test(event.venue)) }
  }
  const normal = await run([auto('gone'), auto('broken')])
  assert.deepEqual(normal.result.failures, [])
  assert.deepEqual(normal.sai.map(event => event.importKey), [`saisha:${slugs.yesung}`, 'saisha:broken'])
  const empty = await run([], { saiShaEmpty: true })
  assert.deepEqual(empty.result.failures, [])
  assert.equal(empty.sai.length, 0)
  const down = await run([auto('gone')], { saiShaDown: true })
  assert.equal(down.result.failures.length, 1)
  assert.equal(down.sai.length, 1)
})

test('merges imported events with hand-added entries', () => {
  const existing = [
    hand('awe-babymonster-choom', '亞博館 AsiaWorld-Arena', 'BABYMONSTER WORLD TOUR [CHOOM]', ['2027-01-08']),
    hand('awe-other-show', '亞博館 10號展館', 'Some Other Concert Tour', ['2027-01-08']),
    hand('ktsp-old', '啟德主場館', 'Old title', ['2027-01-29'], {
      source: `https://kaitaksportspark.com.hk/tc/events-tickets/${slugs.disney}`, note: '人手備註',
    }),
    hand('gopark-x', '西沙 GO PARK', 'Go Park Show', ['2027-01-02']),
    hand('past', '亞博館 3號展館', 'Finished Show', ['2026-12-19']),
    hand('auto-gone', '亞博館 3號展館', 'Cancelled Show', ['2027-02-02'], { importKey: 'awe:1' }),
    hand('auto-kept', '啟德主場館', 'Unchecked', ['2027-02-02'], { importKey: 'kaitak:unchecked' }),
  ]
  const items = new Map(parseAweList(aweList).map(item => [item.id, item]))
  const imported = [
    buildAweEvent(items.get('26517'), parseAweDetail(babymonster)),
    parseKaiTakEvent(disney, slugs.disney),
  ]
  const merged = mergeEvents(existing, imported, {
    today: '2026-12-21', okSources: new Set(['awe', 'kaitak']), unresolvedKeys: new Set(['kaitak:unchecked']),
  })
  const byId = new Map(merged.map(event => [event.id, event]))
  assert.equal(byId.get('awe-babymonster-choom').importKey, 'awe:26517')
  assert.equal(byId.get('awe-babymonster-choom').shows.length, 3)
  assert.ok(byId.has('awe-other-show')) // 同日但唔同活動，唔會誤認
  assert.equal(byId.get('ktsp-old').title, 'Old title') // 保留人手標題
  assert.equal(byId.get('ktsp-old').venue, '啟德體藝館') // 其餘跟官網
  assert.equal(byId.get('ktsp-old').note, '另有較早場次，呢度只列每日最後一場')
  assert.ok(byId.has('gopark-x'))
  assert.ok(!byId.has('past'))
  assert.ok(!byId.has('auto-gone'))
  assert.ok(byId.has('auto-kept'))
  assert.equal(merged.length, 5)

  // 來源失敗：自動活動原封不動保留。
  const failed = mergeEvents(existing, [], { today: '2026-12-21', okSources: new Set() })
  assert.ok(failed.some(event => event.id === 'auto-gone'))
  // 活動頁讀唔到（partial）：保留舊資料，唔用淨係列表嘅版本覆蓋。
  const partial = mergeEvents(existing, [{ ...imported[0], partial: true, shows: [{ date: '2027-01-08', start: null }] }],
    { today: '2026-12-21', okSources: new Set(['awe']) })
  assert.equal(partial.find(event => event.id === 'awe-babymonster-choom').title, 'BABYMONSTER WORLD TOUR [CHOOM]')
})

async function eventsFile(t, events) {
  const directory = await mkdtemp(join(tmpdir(), 'test-venues-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const output = pathToFileURL(join(directory, 'events.json'))
  await writeFile(output, `${JSON.stringify({ version: 1, updated: '2026-12-10', timezone: 'Asia/Hong_Kong', note: 'old', events }, null, 2)}\n`)
  return output
}

function fakeSite({ kaiTakDown = false, aweDown = false, saiShaDown = false, saiShaEmpty = false } = {}) {
  const detail = { 25540: mirror, 27728: hyrox, 25039: rainbow, 26517: babymonster }
  const kaiTak = { [slugs.disney]: disney, [slugs.aaronKwok]: aaronKwok, [slugs.nbl]: nbl, [slugs.brunoMars]: brunoMars }
  const saiSha = { [slugs.mallShow]: mallShow, ...(saiShaEmpty ? {} : { [slugs.yesung]: yesung }) }
  return async url => {
    if (url.includes('goparksaisha')) {
      if (saiShaDown) throw new Error('HTTP 503')
      const link = slug => `https://www.goparksaisha.hk/tc/happening-event/${slug}/`
      if (url.endsWith('/happenings/')) return Object.keys(saiSha).map(slug => `<a href="${link(slug)}">`).join('')
      if (url.endsWith('sitemap.xml')) return Object.keys(saiSha).map(slug => `<url><loc>${link(slug)}</loc><lastmod>2026-12-15T00:00:00+00:00</lastmod></url>`).join('')
      const slug = url.split('/').at(-2)
      if (slug === 'broken') return '<html></html>'
      if (saiSha[slug]) return saiSha[slug]
      throw Object.assign(new Error(`HTTP 404 ${slug}`), { status: 404 })
    }
    if (url.endsWith('sitemap.xml')) {
      if (kaiTakDown) throw new Error('HTTP 503')
      return Object.keys(kaiTak).map(slug => `<loc>https://www.kaitaksportspark.com.hk/tc/events-tickets/${slug}</loc>`).join('\n')
    }
    if (url.includes('kaitaksportspark')) {
      const slug = url.split('/').pop()
      if (kaiTak[slug]) return kaiTak[slug]
      throw new Error(`HTTP 404 ${slug}`)
    }
    if (url.endsWith('/upcoming-events/')) {
      if (aweDown) throw new Error('HTTP 503')
      return aweList
    }
    const id = url.match(/ebmsid=(\d+)/)?.[1]
    return detail[id] ?? '<html></html>'
  }
}

test('updates events.json end to end and is stable when nothing changes', async t => {
  const output = await eventsFile(t, [hand('gopark-x', '西沙 GO PARK', 'Go Park Show', ['2027-01-02'])])
  const now = new Date('2026-12-20T16:30:00Z') // 香港 12月21日
  const result = await updateVenues({ output, load: fakeSite(), now, log: () => {} })
  assert.deepEqual(result.failures, [])
  const file = JSON.parse(await readFile(output, 'utf8'))
  assert.equal(file.updated, '2026-12-21')
  assert.equal(file.timezone, 'Asia/Hong_Kong')
  assert.ok(file.events.some(event => event.id === 'gopark-x'))
  assert.ok(file.events.some(event => event.importKey === `kaitak:${slugs.aaronKwok}`))
  assert.ok(!file.events.some(event => /NBL/.test(event.title)))
  assert.ok(file.events.some(event => event.importKey === 'awe:25540'))
  assert.ok(!file.events.some(event => event.importKey === 'awe:24489')) // 考試
  for (const event of file.events) {
    assert.ok(event.id && event.title && event.venue && Array.isArray(event.shows))
    assert.ok(event.shows.every(show => /^\d{4}-\d{2}-\d{2}$/.test(show.date) && (show.start === null || /^\d{2}:\d{2}$/.test(show.start))))
  }
  const first = await readFile(output, 'utf8')
  await updateVenues({ output, load: fakeSite(), now: new Date('2026-12-21T03:00:00Z'), log: () => {} })
  assert.equal(await readFile(output, 'utf8'), first)
})

test('keeps existing entries when a site is down and reports the failure', async t => {
  const kept = hand('ktsp-x', '啟德主場館', 'Kept', ['2027-03-01'], { importKey: 'kaitak:kept' })
  const output = await eventsFile(t, [kept])
  const result = await updateVenues({ output, load: fakeSite({ kaiTakDown: true }), now: new Date('2026-12-21T00:00:00Z'), log: () => {} })
  assert.equal(result.failures.length, 1)
  const file = JSON.parse(await readFile(output, 'utf8'))
  assert.ok(file.events.some(event => event.id === 'ktsp-x'))
  assert.ok(file.events.some(event => event.importKey === 'awe:25540'))
})

test('refuses a result far smaller than the current list', async t => {
  const many = Array.from({ length: 100 }, (_, index) => hand(`awe-${index}`, '亞博館 3號展館', `Show ${index}`, ['2027-03-01'], { importKey: `awe:x${index}` }))
  const output = await eventsFile(t, many)
  const result = await updateVenues({ output, load: fakeSite({ kaiTakDown: true }), now: new Date('2026-12-21T00:00:00Z'), log: () => {} })
  assert.equal(result.failures.length, 2)
  assert.match(result.failures[1], /awe safety check failed/)
  assert.equal(JSON.parse(await readFile(output, 'utf8')).events.length, 100)
})
