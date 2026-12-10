import type {
	BrowserFrameInterface,
	BrowserFrameOptions,
	BrowserHandleInterface,
	BrowserContentInterface,
	BrowserCallOptions,
	CDPHandler,
	CDPClientInterface,
} from './types.js'
import { BrowserHandle } from './BrowserHandle.js'
import { BrowserContent } from './BrowserContent.js'
import { BROWSER_FRAME_WORLD_NAME, BROWSER_RESULT_LIMIT } from './constants.js'
import { compileGuardedEvaluateExpression, compileReadFunction } from './compilers.js'
import { readBrowserWorld, readEvaluationResult, requireBrowserString } from './helpers.js'
import { BrowserError } from './errors.js'
import { isRecord, isString } from '@orkestrel/contract'

/**
 * Represents one attached document frame, evaluated through its own CDP execution world.
 *
 * @remarks
 * The optional `epoch` option reads the frame's navigation counter, which lets `read()` mark a
 * reading stale after a later navigation. The optional `world` option resolves a cached
 * isolated-world context, which lets a page share one world across reads. The owning page
 * supplies these callbacks for its documents.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const [frame] = page.frames()
 * console.log(frame?.id, frame?.url, await frame?.title())
 * await browser.destroy()
 * ```
 */
export class BrowserFrame implements BrowserFrameInterface {
	readonly #client: CDPClientInterface
	readonly #session: BrowserFrameOptions['session']
	readonly #id: string
	readonly #parent: BrowserFrameOptions['parent']
	readonly #name: BrowserFrameOptions['name']
	readonly #isolated: boolean
	readonly #epoch: BrowserFrameOptions['epoch']
	readonly #world: BrowserFrameOptions['world']
	readonly #assertion: BrowserFrameOptions['assert']
	#url: BrowserFrameOptions['url']

	constructor(client: CDPClientInterface, options: BrowserFrameOptions) {
		this.#client = client
		this.#session = options.session
		this.#id = options.id
		this.#url = options.url
		this.#parent = options.parent
		this.#name = options.name
		this.#isolated = options.isolated ?? true
		this.#epoch = options.epoch
		this.#world = options.world
		this.#assertion = options.assert
	}

	get id(): string {
		return this.#id
	}

	get parent(): string | undefined {
		return this.#parent
	}

	get name(): string | undefined {
		return this.#name
	}

	get url(): string {
		return isString(this.#url) ? this.#url : this.#url.get()
	}

	async title(options?: BrowserCallOptions): Promise<string> {
		this.#assert()
		const result = await this.#evaluate('document.title', options)
		return requireBrowserString(result, 'Document title')
	}

	async read(options?: BrowserCallOptions): Promise<BrowserContentInterface> {
		this.#assert()
		// The epoch is sampled before the capture is issued, so a navigation that lands while the
		// evaluation is in flight leaves the reading stale rather than current.
		const epoch = this.#epoch?.()
		options?.signal?.throwIfAborted()
		const session = await this.#sessionId()
		const context =
			this.#world === undefined
				? await this.#create(session, options)
				: await this.#world(session, options)
		const result = await this.#client.send(
			'Runtime.evaluate',
			{
				expression: compileGuardedEvaluateExpression(
					`(${compileReadFunction()})()`,
					BROWSER_RESULT_LIMIT,
				),
				returnByValue: true,
				awaitPromise: true,
				contextId: context,
			},
			{ session, ...options },
		)
		const capture = readEvaluationResult(result)
		if (
			!isRecord(capture) ||
			!isString(capture['url']) ||
			!isString(capture['title']) ||
			!isString(capture['html'])
		) {
			throw new BrowserError('PROTOCOL', 'Browser read capture is malformed', { frame: this.#id })
		}
		// A capture that a navigation overtook must not regress the frame URL the navigation set.
		if (this.#epoch === undefined || this.#epoch() === epoch) {
			if (isString(this.#url)) this.#url = capture['url']
			else this.#url.set(capture['url'])
		}
		return new BrowserContent({
			url: capture['url'],
			title: capture['title'],
			html: capture['html'],
			...(epoch === undefined || this.#epoch === undefined
				? {}
				: { epoch, navigation: this.#epoch }),
		})
	}

	async evaluate(expression: string, options?: BrowserCallOptions): Promise<unknown> {
		this.#assert()
		return await this.#evaluate(
			compileGuardedEvaluateExpression(expression, BROWSER_RESULT_LIMIT),
			options,
		)
	}

	async handle(expression: string, options?: BrowserCallOptions): Promise<BrowserHandleInterface> {
		this.#assert()
		const session = await this.#sessionId()
		const params: Record<string, unknown> = {
			expression,
			returnByValue: false,
			awaitPromise: true,
		}
		const context = await this.#context(session, options)
		if (context !== undefined) params['contextId'] = context
		const result = await this.#client.send('Runtime.evaluate', params, {
			session,
			...options,
		})
		if (
			!isRecord(result) ||
			!isRecord(result['result']) ||
			!isString(result['result']['objectId'])
		) {
			throw new BrowserError('PROTOCOL', 'Browser expression did not resolve to an object handle', {
				frame: this.#id,
			})
		}
		return new BrowserHandle(this.#client, { session, id: result['result']['objectId'] })
	}

	async send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		options?: BrowserCallOptions,
	): Promise<unknown> {
		this.#assert()
		return await this.#client.send(method, params, {
			session: await this.#sessionId(),
			...options,
		})
	}

	async subscribe(method: string, handler: CDPHandler): Promise<void> {
		this.#assert()
		this.#client.subscribe(method, handler, await this.#sessionId())
	}

	async unsubscribe(method: string, handler: CDPHandler): Promise<void> {
		this.#client.unsubscribe(method, handler, await this.#sessionId())
	}

	#assert(): void {
		this.#assertion?.()
		if (!this.#client.connected) {
			throw new BrowserError('CLOSED', 'Browser frame is disconnected', { frame: this.#id })
		}
	}

	async #evaluate(expression: string, options?: BrowserCallOptions): Promise<unknown> {
		const session = await this.#sessionId()
		const params: Record<string, unknown> = {
			expression,
			returnByValue: true,
			awaitPromise: true,
		}

		const context = await this.#context(session, options)
		if (context !== undefined) params['contextId'] = context

		const result = await this.#client.send('Runtime.evaluate', params, {
			session,
			...options,
		})
		return readEvaluationResult(result)
	}

	async #context(session: string, options?: BrowserCallOptions): Promise<number | undefined> {
		if (!this.#isolated) return undefined
		if (this.#world !== undefined) return await this.#world(session, options)
		return await this.#create(session, options)
	}

	async #create(session: string, options?: BrowserCallOptions): Promise<number> {
		const world = await this.#client.send(
			'Page.createIsolatedWorld',
			{ frameId: this.#id, worldName: BROWSER_FRAME_WORLD_NAME },
			{ session, ...options },
		)
		return readBrowserWorld(world, this.#id)
	}

	async #sessionId(): Promise<string> {
		if (isString(this.#session)) return this.#session
		return await this.#session(this.#id)
	}
}
