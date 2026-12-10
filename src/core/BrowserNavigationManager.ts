import type {
	BrowserCallOptions,
	BrowserNavigationManagerInterface,
	BrowserNavigationManagerOptions,
	BrowserNavigationRecordInterface,
	BrowserPageInterface,
	CDPClientInterface,
} from './types.js'
import { BrowserNavigationRecord } from './BrowserNavigationRecord.js'
import { BROWSER_DEFAULT_TIMEOUT_MS } from './constants.js'
import { validateBrowserPageOpen, matchesBrowserURL, validateBrowserTimeout } from './helpers.js'
import { BrowserError } from './errors.js'
import { isString } from '@orkestrel/contract'

/**
 * Parks URL-pattern and network-idle waits on page events and abort signals, and opens the records
 * that settle the navigation an input starts.
 *
 * @remarks
 * `steps` carries the navigation steps the page accepts from the session that owns each frame,
 * and `parent` returns the parent the page last recorded for a frame, or `undefined` when the
 * page cannot name it. A record opened here rejects its pending waits with the page-closed error
 * when the page closes.
 *
 * @remarks The owner exposes this entity through `page.navigation`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const url = await page.navigation.wait('https://example.com/done', { timeout: 5_000 })
 * await page.navigation.idle()
 * console.log(url)
 * await browser.destroy()
 * ```
 */
export class BrowserNavigationManager implements BrowserNavigationManagerInterface {
	readonly #page: BrowserPageInterface
	readonly #client: CDPClientInterface
	readonly #session: string
	readonly #loader: BrowserNavigationManagerOptions['loader']
	readonly #steps: BrowserNavigationManagerOptions['steps']
	readonly #parent: BrowserNavigationManagerOptions['parent']
	// Aborts with the page-closed error when the page closes, which ends every record.
	readonly #lifetime = new AbortController()
	readonly #waits: Map<
		symbol,
		{
			readonly pattern: string | undefined
			readonly timer: ReturnType<typeof setTimeout>
			readonly signal: AbortSignal | undefined
			readonly listener: (() => void) | undefined
			readonly resolve: (url: string) => void
			readonly reject: (error: unknown) => void
		}
	> = new Map()
	readonly #navigateHandler = this.#handleNavigate.bind(this)
	readonly #lifecycleHandler = this.#handleLifecycle.bind(this)
	readonly #closeHandler = this.#handleClose.bind(this)

	constructor(page: BrowserPageInterface, options: BrowserNavigationManagerOptions) {
		this.#page = page
		this.#client = options.client
		this.#session = options.session
		this.#loader = options.loader
		this.#steps = options.steps
		this.#parent = options.parent
		this.#page.emitter.on('navigate', this.#navigateHandler)
		this.#page.emitter.on('close', this.#closeHandler)
		this.#client.subscribe('Page.lifecycleEvent', this.#lifecycleHandler, this.#session)
	}

	async wait(pattern: string, options?: BrowserCallOptions): Promise<string> {
		const timeout = this.#timeout(options)
		if (options?.signal?.aborted === true) throw options.signal.reason
		if (matchesBrowserURL(this.#page.url, pattern)) return this.#page.url
		return await this.#park(pattern, timeout, options?.signal)
	}

	async idle(options?: BrowserCallOptions): Promise<void> {
		const timeout = this.#timeout(options)
		if (options?.signal?.aborted === true) throw options.signal.reason
		await this.#park(undefined, timeout, options?.signal)
	}

	record(frame: string): BrowserNavigationRecordInterface {
		validateBrowserPageOpen(this.#page, this.#client)
		return new BrowserNavigationRecord(this.#steps, {
			main: this.#page.id,
			parent: this.#parent,
			frame,
			signal: this.#lifetime.signal,
		})
	}

	#park(pattern: string | undefined, timeout: number, signal?: AbortSignal): Promise<string> {
		const deferred = Promise.withResolvers<string>()
		const id = Symbol(pattern ?? 'idle')
		const timer = setTimeout(() => {
			this.#settle(id)
			deferred.reject(
				new BrowserError(
					'TIMEOUT',
					pattern === undefined
						? 'Browser network idle wait timed out'
						: 'Browser URL wait timed out',
					{ operation: 'wait', ...(pattern === undefined ? {} : { pattern }), timeout },
				),
			)
		}, timeout)
		const listener = signal === undefined ? undefined : this.#abort(id, signal, deferred.reject)
		if (listener !== undefined) signal?.addEventListener('abort', listener, { once: true })
		this.#waits.set(id, {
			pattern,
			timer,
			signal,
			listener,
			resolve: deferred.resolve,
			reject: deferred.reject,
		})
		return deferred.promise
	}

	#abort(id: symbol, signal: AbortSignal, reject: (error: unknown) => void): () => void {
		return () => {
			this.#settle(id)
			reject(signal.reason)
		}
	}

	#settle(id: symbol):
		| {
				readonly pattern: string | undefined
				readonly timer: ReturnType<typeof setTimeout>
				readonly signal: AbortSignal | undefined
				readonly listener: (() => void) | undefined
				readonly resolve: (url: string) => void
				readonly reject: (error: unknown) => void
		  }
		| undefined {
		const wait = this.#waits.get(id)
		if (wait === undefined) return undefined
		clearTimeout(wait.timer)
		if (wait.listener !== undefined) wait.signal?.removeEventListener('abort', wait.listener)
		this.#waits.delete(id)
		return wait
	}

	#handleNavigate(url: string): void {
		for (const [id, wait] of this.#waits) {
			if (wait.pattern === undefined || !matchesBrowserURL(url, wait.pattern)) continue
			this.#settle(id)?.resolve(url)
		}
	}

	#handleLifecycle(params: Readonly<Record<string, unknown>>): void {
		const loader = this.#loader()
		if (params['name'] !== 'networkIdle' || !isString(params['loaderId'])) return
		if (loader === undefined || params['loaderId'] !== loader) return
		for (const [id, wait] of this.#waits) {
			if (wait.pattern !== undefined) continue
			this.#settle(id)?.resolve(this.#page.url)
		}
	}

	#handleClose(): void {
		this.#client.unsubscribe('Page.lifecycleEvent', this.#lifecycleHandler, this.#session)
		const closed = new BrowserError(
			'CLOSED',
			'Browser navigation wait ended because the page closed',
		)
		for (const id of [...this.#waits.keys()]) this.#settle(id)?.reject(closed)
		this.#lifetime.abort(closed)
	}

	#timeout(options?: BrowserCallOptions): number {
		const timeout = options?.timeout ?? BROWSER_DEFAULT_TIMEOUT_MS
		validateBrowserTimeout(timeout)
		return timeout
	}
}
