import type { BrowserClockInterface, BrowserFrameInterface } from './types.js'
import { BROWSER_DEFAULT_TIMEOUT_MS } from './constants.js'
import { BrowserError } from './errors.js'
import { settleBrowserTeardown } from './helpers.js'
import { isFiniteNumber, settle } from '@orkestrel/contract'

/**
 * Controls the Chromium virtual-time budget for deterministic page timers.
 *
 * @remarks The owner exposes this entity through `page.clock`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * await page.clock.start(Date.UTC(2030, 0, 1))
 * await page.clock.advance(1_000)
 * await page.clock.stop()
 * await browser.destroy()
 * ```
 */
export class BrowserClock implements BrowserClockInterface {
	readonly #frame: BrowserFrameInterface
	#active = false
	readonly #budgets = new Set<PromiseWithResolvers<void>>()
	readonly #budgetHandler = this.#handleBudget.bind(this)

	constructor(frame: BrowserFrameInterface) {
		this.#frame = frame
	}

	get active(): boolean {
		return this.#active
	}

	async start(time = Date.now()): Promise<void> {
		if (this.#active) throw new BrowserError('ARGUMENT', 'Browser clock is already active')
		if (!isFiniteNumber(time) || time < 0) {
			throw new BrowserError('ARGUMENT', 'Browser clock time must be a non-negative finite epoch', {
				time,
			})
		}
		await this.#frame.send('Emulation.setVirtualTimePolicy', {
			policy: 'pause',
			initialVirtualTime: time / 1000,
		})
		this.#active = true
	}

	async pause(): Promise<void> {
		this.#assert()
		this.#idle()
		await this.#frame.send('Emulation.setVirtualTimePolicy', { policy: 'pause' })
	}

	async resume(): Promise<void> {
		this.#assert()
		this.#idle()
		await this.#frame.send('Emulation.setVirtualTimePolicy', {
			policy: 'advance',
			maxVirtualTimeTaskStarvationCount: 10_000,
		})
	}

	async advance(ms: number): Promise<void> {
		this.#assert()
		this.#idle()
		if (!isFiniteNumber(ms) || ms < 0) {
			throw new BrowserError('ARGUMENT', 'Browser clock advance must be non-negative and finite', {
				ms,
			})
		}
		if (ms === 0) {
			await this.pause()
			return
		}
		const deferred = Promise.withResolvers<void>()
		this.#budgets.add(deferred)
		try {
			await this.#frame.subscribe('Emulation.virtualTimeBudgetExpired', this.#budgetHandler)
		} catch (error) {
			this.#budgets.delete(deferred)
			throw error
		}
		const timer = setTimeout(() => {
			deferred.reject(
				new BrowserError('TIMEOUT', 'Browser virtual-time budget timed out', {
					operation: 'advance',
					ms,
				}),
			)
		}, BROWSER_DEFAULT_TIMEOUT_MS)
		const failure = await this.#advanceBudget(ms, deferred.promise)
		clearTimeout(timer)
		const settled = await settleBrowserTeardown(
			() => this.#frame.unsubscribe('Emulation.virtualTimeBudgetExpired', this.#budgetHandler),
			() => this.#frame.send('Emulation.setVirtualTimePolicy', { policy: 'pause' }),
		)
		this.#budgets.delete(deferred)
		const reason = failure ?? settled
		if (reason !== undefined) throw reason
	}

	async stop(): Promise<void> {
		if (!this.#active) return
		this.#idle()
		await this.#frame.send('Emulation.setVirtualTimePolicy', {
			policy: 'advance',
			maxVirtualTimeTaskStarvationCount: 10_000,
		})
		this.#active = false
	}

	async #advanceBudget(ms: number, promise: Promise<void>): Promise<unknown> {
		const advanced = await settle(async () => {
			await this.#frame.send('Emulation.setVirtualTimePolicy', {
				policy: 'advance',
				budget: ms,
				maxVirtualTimeTaskStarvationCount: 10_000,
			})
			await promise
		})
		return advanced.success ? undefined : advanced.error
	}

	#assert(): void {
		if (!this.#active) throw new BrowserError('ARGUMENT', 'Browser clock is not active')
	}

	#idle(): void {
		if (this.#budgets.size !== 0)
			throw new BrowserError('ARGUMENT', 'Browser clock advance is already active')
	}

	#handleBudget(): void {
		for (const budget of this.#budgets) budget.resolve()
	}
}
