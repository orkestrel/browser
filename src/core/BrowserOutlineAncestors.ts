import type {
	BrowserOutlineAncestorsInput,
	BrowserOutlineAncestorsInterface,
	BrowserOutlineNode,
} from './types.js'

/**
 * Traverses outline parents lazily through the supplied index.
 *
 * @example
 * ```ts
 * import { BrowserOutlineAncestors } from '@orkestrel/browser'
 *
 * const ancestors = new BrowserOutlineAncestors({ node: undefined, index: new Map() })
 * console.log(Array.from(ancestors).length)
 * ```
 */
export class BrowserOutlineAncestors
	extends Iterator<BrowserOutlineNode, undefined>
	implements BrowserOutlineAncestorsInterface
{
	readonly #index: BrowserOutlineAncestorsInput['index']
	#current: BrowserOutlineNode | undefined
	#started = false

	constructor(input: BrowserOutlineAncestorsInput) {
		super()
		this.#current = input.node
		this.#index = input.index
	}

	next(): IteratorResult<BrowserOutlineNode, undefined> {
		if (this.#started && this.#current !== undefined)
			this.#current = this.#index.get(`${this.#current.session}:${this.#current.parent}`)
		this.#started = true
		return this.#current === undefined
			? { done: true, value: undefined }
			: { done: false, value: this.#current }
	}
}
