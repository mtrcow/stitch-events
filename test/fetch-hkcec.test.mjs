import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { parseHkcecEvents, updateHkcec } from '../scripts/fetch-hkcec.mjs'

const [page0, page1] = await Promise.all([0, 1].map(page =>
  readFile(new URL(`./fixtures/en_page${page}.html`, import.meta.url), 'utf8')))
const singleDate = `
  <div class="event-title">Example &amp; Friends &#x266B;<br /> 1/2/2027</div>
  <div class="event-nature"><a href="#">Public</a></div>
`
const source = 'https://www.hkcec.com/en/event-calendar'
const jmaTitle = 'JMA Hong Kong International Jewelry Show'

async function outputFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'test-hkcec-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return pathToFileURL(join(directory, 'hkcec.json'))
}

test('parses fixture counts, dates, access and organiser links while excluding invitations', () => {
  const firstPage = parseHkcecEvents(page0)
  const secondPage = parseHkcecEvents(page1)
  assert.equal(firstPage.length, 8)
  assert.equal(secondPage.length, 9)
  assert.deepEqual(firstPage.find(event => event.title === jmaTitle), {
    title: jmaTitle, startDate: '2026-12-10', endDate: '2026-12-13',
    access: 'Trade and Public', organiser: "Hong Kong Jewelry Manufacturers' Association",
  })
  assert.ok(!firstPage.some(event => event.title.includes('YYCS')))
  assert.ok(firstPage.some(event => event.title.startsWith('Diving & Resort')))
  assert.ok(secondPage.some(event => event.access === 'Trade'))
  assert.ok(secondPage.some(event => event.access === 'By Registration'))
})

test('deduplicates featured rows after normalising title whitespace', () => {
  const featured = page0.match(/<div class="event-title">\s*JMA Hong Kong International Jewelry Show[\s\S]*?(?=<div class="event-phone)/)[0]
  const withFeatured = featured.replace('JMA Hong', 'JMA&nbsp; Hong') + page0
  assert.equal(parseHkcecEvents(withFeatured).length, 8)
  assert.equal(parseHkcecEvents(withFeatured).filter(event => event.title === jmaTitle).length, 1)
})

test('parses a single date and rejects impossible calendar dates', () => {
  assert.deepEqual(parseHkcecEvents(singleDate), [{
    title: 'Example & Friends ♫', startDate: '2027-02-01', endDate: '2027-02-01',
    access: 'Public', organiser: null,
  }])
  assert.deepEqual(parseHkcecEvents(singleDate.replace('1/2/2027', '29/2/2027')), [])
})

test('stops on a duplicate page, filters by HK date, and keeps timestamps stable for identical data', async t => {
  const output = await outputFile(t)
  const requested = []
  const loadPage = async page => {
    requested.push(page)
    return [page0, page1, page0][page]
  }
  assert.equal(await updateHkcec({ output, loadPage, now: new Date('2026-12-12T16:00:00Z') }), 17)
  assert.deepEqual(requested, [0, 1, 2])
  const first = await readFile(output, 'utf8')
  const { updated, version, source: calendar, events } = JSON.parse(first)
  assert.equal(updated, '2026-12-13T00:00:00.000+08:00')
  assert.equal(version, 1)
  assert.equal(calendar, source)
  assert.deepEqual(events.map(event => event.startDate), events.map(event => event.startDate).sort())
  assert.deepEqual(events.find(event => event.title === jmaTitle), {
    id: 'hkcec-jma-hong-kong-international-jewelry-show-2026-12-10',
    title: jmaTitle, venue: '會展', area: '灣仔', category: 'exhibition', access: 'Trade and Public',
    startDate: '2026-12-10', endDate: '2026-12-13', source,
  })
  assert.equal(events.find(event => event.title.includes('Twins')).category, 'concert')
  await updateHkcec({ output, loadPage, now: new Date('2026-12-13T03:00:00Z') })
  assert.equal(await readFile(output, 'utf8'), first)
  assert.equal(await updateHkcec({ output, loadPage, now: new Date('2026-12-13T16:00:00Z') }), 12)
  assert.ok(!JSON.parse(await readFile(output, 'utf8')).events.some(event => event.title === jmaTitle))
})

test('requests at most 15 pages', async t => {
  const output = await outputFile(t)
  const requested = []
  const loadPage = async page => {
    requested.push(page)
    return singleDate.replace('Example', `Example ${page}`)
  }
  assert.equal(await updateHkcec({ output, loadPage, now: new Date('2026-12-10T00:00:00Z') }), 15)
  assert.deepEqual(requested, Array.from({ length: 15 }, (_, page) => page))
})

test('preserves the existing file for empty results and results below 30 percent', async t => {
  const output = await outputFile(t)
  const previous = JSON.stringify({ events: Array.from({ length: 30 }, (_, id) => ({ id })) })
  await writeFile(output, previous)
  const now = new Date('2026-12-10T00:00:00Z')
  for (const html of ['', page0]) {
    await assert.rejects(
      updateHkcec({ output, now, loadPage: async page => page === 0 ? html : '' }),
      /HKCEC safety check failed/,
    )
    assert.equal(await readFile(output, 'utf8'), previous)
  }
  assert.equal(await updateHkcec({ output, now, loadPage: async page => page === 0 ? page1 : '' }), 9)
})
