import type { BrowserOrdinalsInterface } from './types.js'

/**
 * Yields positive ordinals for fallback secret parameter names.
 *
 * @example
 * ```ts
 * import { BrowserOrdinals } from '@orkestrel/browser'
 *
 * const ordinals = new BrowserOrdinals()
 * const first = ordinals.next().value
 * const second = ordinals.next().value
 * console.log(first, second)
 * ```
 */
export class BrowserOrdinals
	extends Iterator<number, undefined>
	implements BrowserOrdinalsInterface
{
	#value = 1

	next(): IteratorYieldResult<number> {
		return { done: false, value: this.#value++ }
	}
}
