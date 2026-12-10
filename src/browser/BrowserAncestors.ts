import type {
	BrowserAncestorReader,
	BrowserAncestorsInput,
	BrowserAncestorsInterface,
} from './types.js'

/**
 * Traverses ancestors lazily while retaining the previously yielded node.
 *
 * @remarks
 * The walk yields the input's `node` first, then the node `parent` reads from each yielded node,
 * and ends at the first `null`. `previous` holds the node yielded before the current one, and the
 * start node until the walk moves.
 *
 * @example
 * ```ts
 * import { BrowserAncestors } from '@orkestrel/browser/browser'
 *
 * const section = document.createElement('section')
 * const button = section.appendChild(document.createElement('button'))
 * const ancestors = new BrowserAncestors({ node: button, parent: (entry) => entry.parentElement })
 * for (const current of ancestors) {
 *   current.localName // 'button', then 'section'
 *   ancestors.previous // the element yielded before `current`
 * }
 * ```
 */
export class BrowserAncestors<T>
	extends Iterator<T, undefined>
	implements BrowserAncestorsInterface<T>
{
	readonly #parent: BrowserAncestorReader<T>
	#current: T | null
	#previous: T | null
	#started = false

	constructor(input: BrowserAncestorsInput<T>) {
		super()
		this.#current = input.node
		this.#previous = input.node
		this.#parent = input.parent
	}

	next(): IteratorResult<T, undefined> {
		if (this.#started && this.#current !== null) {
			this.#previous = this.#current
			this.#current = this.#parent(this.#current)
		}
		this.#started = true
		return this.#current === null
			? { done: true, value: undefined }
			: { done: false, value: this.#current }
	}

	get previous(): T | null {
		return this.#previous
	}
}
