import type { BrowserHoldInterface, BrowserHoldOptions } from './types.js'

/**
 * Owns a replay's caller token and releases its admission reservation once.
 *
 * @example
 * ```ts
 * import { BrowserHold } from '@orkestrel/browser'
 *
 * let held = true
 * const hold = new BrowserHold('add-kettle', {
 *   release: () => {
 *     held = false
 *   },
 * })
 * console.log(hold.name, hold.token, held)
 * hold.destroy()
 * hold.destroy()
 * console.log(held)
 * ```
 */
export class BrowserHold implements BrowserHoldInterface {
	readonly #name: string
	readonly #token = crypto.randomUUID()
	#release: BrowserHoldOptions['release'] | undefined

	constructor(name: string, options: BrowserHoldOptions) {
		this.#name = name
		this.#release = options.release
	}

	get name(): string {
		return this.#name
	}

	get token(): string {
		return this.#token
	}

	destroy(): void {
		const release = this.#release
		this.#release = undefined
		release?.()
	}
}
