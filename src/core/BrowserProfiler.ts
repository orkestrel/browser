import type { BrowserFrameInterface, BrowserProfile, BrowserProfilerInterface } from './types.js'
import { readBrowserProfile } from './helpers.js'
import { BrowserError } from './errors.js'
import { isInteger } from '@orkestrel/contract'

/**
 * Records sampled JavaScript CPU profiles over one frame's Profiler domain.
 *
 * @remarks The owner exposes this entity through `page.diagnostics.profiler`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * await page.diagnostics.profiler.start()
 * await page.evaluate('for (let i = 0; i < 1e6; i++) Math.sqrt(i)')
 * const profile = await page.diagnostics.profiler.stop()
 * console.log(profile.nodes.length, profile.samples.length)
 * await browser.destroy()
 * ```
 */
export class BrowserProfiler implements BrowserProfilerInterface {
	readonly #frame: BrowserFrameInterface
	#active = false

	constructor(frame: BrowserFrameInterface) {
		this.#frame = frame
	}

	get active(): boolean {
		return this.#active
	}

	async start(interval?: number): Promise<void> {
		if (this.#active) throw new BrowserError('ARGUMENT', 'Browser CPU profiling is already active')
		if (interval !== undefined) {
			if (!isInteger(interval) || interval <= 0) {
				throw new BrowserError(
					'ARGUMENT',
					'Browser CPU sampling interval must be a positive integer',
					{
						interval,
					},
				)
			}
			await this.#frame.send('Profiler.setSamplingInterval', { interval })
		}
		await this.#frame.send('Profiler.enable')
		try {
			await this.#frame.send('Profiler.start')
			this.#active = true
		} catch (error) {
			await this.#frame.send('Profiler.disable').catch(() => undefined)
			throw error
		}
	}

	async stop(): Promise<BrowserProfile> {
		if (!this.#active) throw new BrowserError('ARGUMENT', 'Browser CPU profiling is not active')
		this.#active = false
		const result = await this.#finish()
		return readBrowserProfile(result)
	}

	async destroy(): Promise<void> {
		if (!this.#active) return
		await this.stop().catch(() => undefined)
	}

	async #finish(): Promise<unknown> {
		try {
			return await this.#frame.send('Profiler.stop')
		} finally {
			await this.#frame.send('Profiler.disable').catch(() => undefined)
		}
	}
}
