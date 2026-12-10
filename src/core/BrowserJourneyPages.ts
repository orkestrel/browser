import type {
	BrowserJourneyRevision,
	BrowserJourneyPagesInterface,
	BrowserJourneyPagesOptions,
	BrowserJourneyStoreInterface,
	BrowserStorePage,
} from './types.js'
import {
	defaultOption,
	instanceOf,
	isBoolean,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'

/** Iterates a store listing while retaining its offset between page requests. */
export class BrowserJourneyPages implements BrowserJourneyPagesInterface {
	readonly #store: BrowserJourneyStoreInterface
	readonly #signal: AbortSignal
	readonly #empty: boolean
	#offset = 0
	#page: BrowserStorePage<BrowserJourneyRevision> | undefined
	#ended = false

	constructor(store: BrowserJourneyStoreInterface, options: BrowserJourneyPagesOptions) {
		const resolved = resolveOptions(
			options,
			{
				signal: requiredOption(instanceOf(AbortSignal)),
				empty: defaultOption(isBoolean, false),
			},
			{ door: 'BrowserJourneyPages' },
		)
		this.#store = store
		this.#signal = resolved.signal
		this.#empty = resolved.empty
	}

	[Symbol.asyncIterator](): this {
		return this
	}

	async next(): Promise<IteratorResult<BrowserStorePage<BrowserJourneyRevision>, undefined>> {
		if (this.#ended) return { done: true, value: undefined }
		if (this.#page !== undefined) {
			this.#offset += this.#page.entries.length
			if (!this.#page.truncated || (this.#empty && this.#page.entries.length === 0)) {
				this.#ended = true
				return { done: true, value: undefined }
			}
		}
		this.#page = await this.#store.list({ signal: this.#signal, offset: this.#offset })
		return { done: false, value: this.#page }
	}
}
