import type {
	BrowserCaptureCursor,
	BrowserCaptureSibling,
	BrowserCaptureSiblingsInput,
	BrowserCaptureSiblingsInterface,
} from './types.js'

/**
 * Traverses paired live and inert siblings while preserving pointers across pruning.
 *
 * @remarks
 * The walk reads the children of `live` last first and pairs each with the child at the same
 * position of `twin`. It saves the sibling pointers before it yields, so a caller can prune the
 * copy between steps without losing the walk's place.
 *
 * @example
 * ```ts
 * import { BrowserCaptureSiblings } from '@orkestrel/browser/browser'
 *
 * const live = document.createElement('div')
 * live.innerHTML = '<a></a><b></b>'
 * const twin = document.importNode(live, true)
 * for (const { child, mirror } of new BrowserCaptureSiblings({ live, twin })) {
 *   mirror.parentNode?.removeChild(mirror) // child is 'b', then 'a'
 * }
 * ```
 */
export class BrowserCaptureSiblings
	extends Iterator<BrowserCaptureSibling, undefined>
	implements BrowserCaptureSiblingsInterface
{
	#element: Element | null
	#counterpart: Element | null
	#child: Node | null
	#mirror: Node | null
	#previous: BrowserCaptureCursor | undefined

	constructor(input: BrowserCaptureSiblingsInput) {
		super()
		this.#element = input.live.lastElementChild
		this.#counterpart = input.twin.lastElementChild
		this.#child = input.live.lastChild
		this.#mirror = input.twin.lastChild
	}

	next(): IteratorResult<BrowserCaptureSibling, undefined> {
		if (this.#previous !== undefined) {
			if (this.#child?.nodeType === 1) {
				this.#element = this.#previous.element
				this.#counterpart = this.#previous.counterpart
			}
			this.#child = this.#previous.child
			this.#mirror = this.#previous.mirror
		}
		if (this.#child === null || this.#mirror === null) {
			this.#previous = undefined
			this.#child = null
			return { done: true, value: undefined }
		}
		this.#previous = {
			child: this.#child.previousSibling,
			mirror: this.#mirror.previousSibling,
			element: this.#element?.previousElementSibling ?? null,
			counterpart: this.#counterpart?.previousElementSibling ?? null,
		}
		return {
			done: false,
			value: {
				child: this.#child,
				mirror: this.#mirror,
				element: this.#element,
				counterpart: this.#counterpart,
			},
		}
	}
}
