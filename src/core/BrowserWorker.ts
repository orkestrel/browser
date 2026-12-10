import type {
	BrowserCallOptions,
	BrowserWorkerCategory,
	BrowserWorkerInterface,
	BrowserWorkerOptions,
	CDPClientInterface,
} from './types.js'
import { BROWSER_RESULT_LIMIT } from './constants.js'
import { compileGuardedEvaluateExpression } from './compilers.js'
import { readEvaluationResult } from './helpers.js'
import { BrowserError } from './errors.js'
import { isString, literalOf, requiredOption, resolveOptions } from '@orkestrel/contract'

/**
 * Represents a dedicated, shared, or service worker attached through a flattened target session.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com/app' })
 * page.emitter.on('worker', async (worker) => {
 *   console.log(worker.id, worker.url, worker.category)
 *   console.log(await worker.evaluate('1 + 1'))
 * })
 * await page.evaluate('new Worker("/worker.js")')
 * await browser.destroy()
 * ```
 */
export class BrowserWorker implements BrowserWorkerInterface {
	readonly #client: CDPClientInterface
	readonly #session: string
	readonly #id: string
	readonly #url: string
	readonly #category: BrowserWorkerCategory
	#closed = false

	constructor(client: CDPClientInterface, options: BrowserWorkerOptions) {
		const resolved = resolveOptions(options, {
			session: requiredOption(isString),
			id: requiredOption(isString),
			url: requiredOption(isString),
			category: requiredOption(literalOf('worker', 'service_worker', 'shared_worker')),
		})
		this.#client = client
		this.#session = resolved.session
		this.#id = resolved.id
		this.#url = resolved.url
		this.#category = resolved.category
	}

	get id(): string {
		return this.#id
	}

	get url(): string {
		return this.#url
	}

	get category(): BrowserWorkerCategory {
		return this.#category
	}

	async evaluate(expression: string, options?: BrowserCallOptions): Promise<unknown> {
		this.#assert()
		return readEvaluationResult(
			await this.#client.send(
				'Runtime.evaluate',
				{
					expression: compileGuardedEvaluateExpression(expression, BROWSER_RESULT_LIMIT),
					returnByValue: true,
					awaitPromise: true,
				},
				{ session: this.#session, ...options },
			),
		)
	}

	async send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		options?: BrowserCallOptions,
	): Promise<unknown> {
		this.#assert()
		return await this.#client.send(method, params, { session: this.#session, ...options })
	}

	destroy(): void {
		this.#closed = true
	}

	async close(): Promise<void> {
		if (this.#closed) return
		this.#closed = true
		try {
			await this.#client.send('Target.closeTarget', { targetId: this.#id })
		} catch {
			// The worker may already have terminated.
		}
	}

	#assert(): void {
		if (this.#closed) throw new BrowserError('CLOSED', 'Browser worker is closed')
		if (!this.#client.connected) throw new BrowserError('CLOSED', 'Browser worker is disconnected')
	}
}
