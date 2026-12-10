import { describe, expect, it } from 'vitest'
import { BrowserCaptureSiblings } from '@src/browser'

describe('BrowserCaptureSiblings', () => {
	it('pairs the live and inert children from the last to the first', () => {
		const live = document.createElement('div')
		live.innerHTML = '<a></a>text<b></b>'
		const twin = document.importNode(live, true)
		const pairs = Array.from(new BrowserCaptureSiblings({ live, twin }))
		expect(pairs.map((pair) => pair.child.nodeName)).toEqual(['B', '#text', 'A'])
		expect(pairs.map((pair) => pair.mirror.nodeName)).toEqual(['B', '#text', 'A'])
		// A text sibling carries the element pointer the walk reaches next.
		expect(pairs.map((pair) => pair.element?.localName)).toEqual(['b', 'a', 'a'])
		expect(pairs.map((pair) => pair.counterpart?.localName)).toEqual(['b', 'a', 'a'])
	})

	it('keeps its place when the copy is pruned between steps', () => {
		const live = document.createElement('div')
		live.innerHTML = '<a></a><i></i><b></b>'
		const twin = document.importNode(live, true)
		const visited: string[] = []
		for (const { child, mirror } of new BrowserCaptureSiblings({ live, twin })) {
			visited.push(child.nodeName)
			mirror.parentNode?.removeChild(mirror)
		}
		expect(visited).toEqual(['B', 'I', 'A'])
		expect(twin.childNodes.length).toBe(0)
	})

	it('yields nothing for an element without children', () => {
		const live = document.createElement('div')
		const twin = document.createElement('div')
		expect(Array.from(new BrowserCaptureSiblings({ live, twin }))).toEqual([])
	})
})
