import { describe, expect, it } from 'vitest'
import { BrowserAncestors } from '@src/browser'

describe('BrowserAncestors', () => {
	it('yields the start node, then each ancestor until the reader returns null', () => {
		const section = document.createElement('section')
		const list = section.appendChild(document.createElement('ul'))
		const item = list.appendChild(document.createElement('li'))
		const ancestors = new BrowserAncestors<Element>({
			node: item,
			parent: (entry) => entry.parentElement,
		})
		expect(Array.from(ancestors).map((entry) => entry.localName)).toEqual(['li', 'ul', 'section'])
	})

	it('retains the node yielded before the current one and starts at the start node', () => {
		const section = document.createElement('section')
		const item = section.appendChild(document.createElement('li'))
		const ancestors = new BrowserAncestors<Element>({
			node: item,
			parent: (entry) => entry.parentElement,
		})
		expect(ancestors.previous).toBe(item)
		const seen: Array<Element | null> = []
		for (const current of ancestors) seen.push(current, ancestors.previous)
		expect(seen.map((entry) => entry?.localName)).toEqual(['li', 'li', 'section', 'li'])
		expect(seen[3]).toBe(item)
	})

	it('yields nothing for a null start node and applies iterator helpers', () => {
		const empty = new BrowserAncestors<Element>({ node: null, parent: () => null })
		expect(Array.from(empty)).toEqual([])
		const section = document.createElement('section')
		const item = section.appendChild(document.createElement('li'))
		const names = new BrowserAncestors<Element>({
			node: item,
			parent: (entry) => entry.parentElement,
		})
			.map((entry) => entry.localName)
			.toArray()
		expect(names).toEqual(['li', 'section'])
	})
})
