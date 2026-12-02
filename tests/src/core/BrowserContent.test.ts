import type { BrowserReadResult, BrowserContentInterface } from '@src/core'
import { describe, expect, it } from 'vitest'
import { BrowserError, BrowserContent, createBrowserContent } from '@src/core'
import { BrowserFixtureValue } from '../../setup.js'

const url = 'https://example.com/notes/'
const html =
	'<html><head><title>Field notes</title></head><body><nav><a href="/home">Section navigation</a></nav><main><h1>Field notes</h1><p>The paragraph the reader wants, with a <a href="/next">relative link</a>.</p></main><footer>Footer links</footer></body></html>'

// === BrowserContent

describe('BrowserReading', () => {
	it('preserves lowered carrier order while caller HTML retains the safety floor', () => {
		const lowered = createBrowserContent({
			url,
			title: '',
			html: '<div><p>Form prose</p><span><br>Field value<br></span><span><br>Chosen label<br></span><div><br>First line<br>Second line<br></div></div>',
		})
		const supplied = createBrowserContent({
			url,
			title: '',
			html: '<p>Outside control</p><form>Form prose</form><select><option>Chosen label</option></select>',
		})
		for (const distill of [true, false]) {
			expect(lowered.markdown({ distill }).text.replace(/\s+/g, ' ').trim()).toBe(
				'Form prose Field value Chosen label First line Second line',
			)
			expect(lowered.text({ distill }).text.replace(/\s+/g, ' ').trim()).toBe(
				'Form prose Field value Chosen label First line Second line',
			)
			expect(supplied.markdown({ distill }).text).toBe('Outside control')
		}
	})
	it('carries the captured url and title and parses the html one time into its handle', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html })

		expect(reading).toBeInstanceOf(BrowserContent)
		expect(reading.url).toBe(url)
		expect(reading.title).toBe('Field notes')
		expect(reading.html.document.category).toBe('document')
		expect(reading.html).toBe(reading.html)
	})

	it('renders distilled Markdown that keeps the main paragraph and drops nav and footer', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html })

		expect(reading.markdown({ distill: true })).toEqual({
			text: '# Field notes\n\nThe paragraph the reader wants, with a [relative link](https://example.com/next).',
			offset: 0,
			total: 96,
		})
	})

	it('renders the whole document as Markdown by default', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html })
		const whole = reading.markdown().text

		expect(whole).toContain('The paragraph the reader wants')
		expect(whole).toContain('[Section navigation](https://example.com/home)')
		expect(whole).toContain('Footer links')
	})

	it('renders distilled plain text and the whole document as plain text with distill false', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html })

		expect(reading.text({ distill: true }).text).toBe(
			'Field notes\nThe paragraph the reader wants, with a relative link.',
		)
		expect(reading.text().text).toBe(
			'Field notes\nSection navigation\nField notes\nThe paragraph the reader wants, with a relative link.\nFooter links',
		)
	})

	it('slices a 10 000-character Markdown projection on line breaks with a constant total', () => {
		const paragraphs = Array.from(
			{ length: 132 },
			(_, index) => `<p>Paragraph ${index} ${'reads on '.repeat((index % 9) + 3)}</p>`,
		).join('')
		const reading = createBrowserContent({
			url,
			title: 'Long notes',
			html: `<main>${paragraphs}</main>`,
		})
		const whole = reading.markdown().text
		const slices: BrowserReadResult[] = []
		while ((slices.at(-1)?.offset ?? 0) + (slices.at(-1)?.text.length ?? 0) < whole.length) {
			const previous = slices.at(-1)
			const offset = previous === undefined ? 0 : previous.offset + previous.text.length
			slices.push(reading.markdown({ offset, limit: 4_000 }))
		}

		expect(whole.length).toBeGreaterThanOrEqual(10_000)
		expect(whole.length).toBeLessThan(12_000)
		expect(slices.length).toBeGreaterThanOrEqual(3)
		expect(slices.map((slice) => slice.text).join('')).toBe(whole)
		expect(slices.every((slice) => slice.text.length <= 4_000)).toBe(true)
		expect(slices.every((slice) => slice.total === whole.length)).toBe(true)
		expect(slices.slice(0, -1).every((slice) => slice.text.endsWith('\n'))).toBe(true)
		expect(slices.at(-1)?.text.endsWith('\n')).toBe(false)
	})

	it('hard-cuts a projection with no line break at the limit', () => {
		const reading = createBrowserContent({
			url,
			title: 'One line',
			html: `<main><p>${'x'.repeat(10_000)}</p></main>`,
		})

		expect(reading.text({ limit: 4_000 }).text).toHaveLength(4_000)
		expect(reading.text({ offset: 8_000, limit: 4_000 })).toEqual({
			text: 'x'.repeat(2_000),
			offset: 8_000,
			total: 10_000,
		})
	})

	it('resolves relative links against the captured url in both projections', () => {
		const reading = createBrowserContent({ url: 'https://example.org/deep/page', title: '', html })

		for (const distill of [true, false]) {
			expect(reading.markdown({ distill }).text).toContain('(https://example.org/next)')
		}
	})

	it('refuses an invalid slice bound with a browser error', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html })

		expect(() => reading.markdown({ offset: -1 })).toThrow(BrowserError)
		expect(() => reading.text({ limit: 0 })).toThrow(BrowserError)
	})

	it('reports stale after the navigation epoch advances past the one recorded at construction', () => {
		const epoch = new BrowserFixtureValue(3)
		const reading: BrowserContentInterface = createBrowserContent({
			url,
			title: 'Field notes',
			html,
			navigation: () => epoch.value,
		})

		expect(reading.stale).toBe(false)
		epoch.value = 4
		expect(reading.stale).toBe(true)
	})

	it('reports stale at construction when the epoch recorded at capture already differs', () => {
		const reading = createBrowserContent({
			url,
			title: 'Field notes',
			html,
			epoch: 2,
			navigation: () => 3,
		})

		expect(reading.stale).toBe(true)
	})

	it('never reports stale without a navigation source', () => {
		const reading = createBrowserContent({ url, title: 'Field notes', html, epoch: 7 })

		expect(reading.stale).toBe(false)
	})
})
