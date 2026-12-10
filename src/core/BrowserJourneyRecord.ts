import type {
	BrowserJourneyRecordInterface,
	BrowserJourneyRecordOptions,
	BrowserRecorderInterface,
} from './types.js'

/**
 * Owns one journey recording from its reservation through save or teardown.
 *
 * @example
 * ```ts
 * import { BrowserJourneyRecord } from '@orkestrel/browser'
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const lifetime = new AbortController()
 * const record = new BrowserJourneyRecord('add-kettle', {
 *   open: async () => page.recorder,
 *   signal: lifetime.signal,
 * })
 * await record.start()
 * console.log(record.name, record.closed, record.recorder === page.recorder)
 * await record.destroy()
 * await browser.destroy()
 * ```
 */
export class BrowserJourneyRecord implements BrowserJourneyRecordInterface {
	readonly #name: string
	readonly #open: BrowserJourneyRecordOptions['open']
	readonly #signal: BrowserJourneyRecordOptions['signal']
	#recorder: BrowserRecorderInterface | undefined
	#started = false
	#closed = false

	constructor(name: string, options: BrowserJourneyRecordOptions) {
		this.#name = name
		this.#open = options.open
		this.#signal = options.signal
	}

	get name(): string {
		return this.#name
	}

	get closed(): boolean {
		return this.#closed
	}

	get recorder(): BrowserRecorderInterface | undefined {
		return this.#started && !this.#closed ? this.#recorder : undefined
	}

	async start(): Promise<void> {
		try {
			this.#recorder = await this.#open()
			await this.#recorder.start()
			this.#signal.throwIfAborted()
			this.#started = true
		} catch (error) {
			this.#closed = true
			await this.#recorder?.destroy()
			throw error
		}
	}

	async destroy(): Promise<void> {
		this.#closed = true
		if (this.#started) await this.#recorder?.destroy()
	}
}
