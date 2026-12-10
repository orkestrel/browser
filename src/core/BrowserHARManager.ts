import { decodeBase64 } from '@orkestrel/codec'
import type {
	BrowserHAR,
	BrowserHAREntry,
	BrowserHARManagerInterface,
	BrowserHARManagerOptions,
	BrowserHAROptions,
	BrowserHARReplayOptions,
	BrowserNetworkManagerInterface,
	BrowserRequest,
	BrowserRequestFailure,
	BrowserResponse,
	BrowserRouteHandler,
} from './types.js'
import { BROWSER_HAR_CREATOR } from './constants.js'
import { browserHARHeadersToRecord, buildBrowserHAREntry, validateBrowserHAR } from './helpers.js'
import { BrowserError } from './errors.js'
import { isJSONValue, settle } from '@orkestrel/contract'

/**
 * Records and replays HTTP archives over one page network manager.
 *
 * @remarks The owner exposes this entity through `page.network.har`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'about:blank' })
 * await page.network.har.start({ content: true })
 * await page.navigate('https://example.com')
 * const archive = await page.network.har.stop()
 * console.log(archive.log.entries.length)
 * await browser.destroy()
 * ```
 */
export class BrowserHARManager implements BrowserHARManagerInterface {
	readonly #network: BrowserNetworkManagerInterface
	readonly #writer: BrowserHARManagerOptions['writer']
	readonly #pending: Map<
		string,
		{
			readonly request: BrowserRequest
			readonly started: number
			readonly response: BrowserResponse | undefined
		}
	> = new Map()
	readonly #entries: BrowserHAREntry[] = []
	readonly #tasks: Set<Promise<void>> = new Set()
	#options: BrowserHAROptions | undefined
	#recording = false
	#failure: unknown
	#archive: BrowserHAR | undefined
	#fallback = false
	readonly #requestHandler = this.#handleRequest.bind(this)
	readonly #responseHandler = this.#handleResponse.bind(this)
	readonly #failureHandler = this.#handleFailure.bind(this)
	readonly #finishHandler = this.#handleFinish.bind(this)
	readonly #replayHandler: BrowserRouteHandler = this.#handleReplay.bind(this)

	constructor(network: BrowserNetworkManagerInterface, options?: BrowserHARManagerOptions) {
		this.#network = network
		this.#writer = options?.writer
	}

	get active(): boolean {
		return this.#recording
	}

	async start(options?: BrowserHAROptions): Promise<void> {
		if (this.#recording) return
		this.#options = options
		this.#entries.length = 0
		this.#pending.clear()
		this.#failure = undefined
		this.#network.emitter.on('request', this.#requestHandler)
		this.#network.emitter.on('response', this.#responseHandler)
		this.#network.emitter.on('failure', this.#failureHandler)
		this.#network.emitter.on('finish', this.#finishHandler)
		this.#recording = true
		try {
			await this.#network.start()
		} catch (error) {
			this.#recording = false
			this.#network.emitter.off('request', this.#requestHandler)
			this.#network.emitter.off('response', this.#responseHandler)
			this.#network.emitter.off('failure', this.#failureHandler)
			this.#network.emitter.off('finish', this.#finishHandler)
			throw error
		}
	}

	async stop(): Promise<BrowserHAR> {
		if (this.#recording) {
			this.#recording = false
			this.#network.emitter.off('request', this.#requestHandler)
			this.#network.emitter.off('response', this.#responseHandler)
			this.#network.emitter.off('failure', this.#failureHandler)
			this.#network.emitter.off('finish', this.#finishHandler)
			await Promise.allSettled([...this.#tasks])
			for (const id of [...this.#pending.keys()]) {
				const pending = this.#pending.get(id)
				if (pending === undefined) continue
				this.#pending.delete(id)
				this.#entries.push(
					buildBrowserHAREntry(
						pending,
						Math.max(0, Date.now() - pending.started),
						undefined,
						'Request was incomplete when recording stopped',
					),
				)
			}
		}
		if (this.#failure !== undefined) {
			throw new BrowserError('HAR', 'Browser HAR recording failed', {
				error: isJSONValue(this.#failure) ? this.#failure : String(this.#failure),
			})
		}
		const har: BrowserHAR = {
			log: {
				version: '1.2',
				creator: BROWSER_HAR_CREATOR,
				entries: [...this.#entries],
			},
		}
		if (this.#options?.path !== undefined) {
			if (this.#writer === undefined) {
				throw new BrowserError('ARGUMENT', 'Browser HAR path requires a configured writer')
			}
			await this.#writer.write(
				this.#options.path,
				new TextEncoder().encode(JSON.stringify(har, undefined, 2)),
			)
		}
		return har
	}

	async replay(har: BrowserHAR, options?: BrowserHARReplayOptions): Promise<void> {
		validateBrowserHAR(har)
		if (this.#archive !== undefined) await this.#network.routes.remove(this.#replayHandler)
		this.#archive = har
		this.#fallback = options?.fallback === true
		try {
			await this.#network.routes.add({}, this.#replayHandler)
		} catch (error) {
			this.#archive = undefined
			this.#fallback = false
			throw error
		}
	}

	async clear(): Promise<void> {
		if (this.#recording) await this.stop()
		const replaying = this.#archive !== undefined
		this.#archive = undefined
		this.#fallback = false
		if (replaying) await this.#network.routes.remove(this.#replayHandler)
		this.#entries.length = 0
		this.#pending.clear()
	}

	#handleRequest(request: BrowserRequest): void {
		if (!this.#recording) return
		this.#pending.set(request.id, {
			request,
			started: request.walltime === undefined ? Date.now() : request.walltime * 1000,
			response: undefined,
		})
	}

	#handleResponse(response: BrowserResponse): void {
		const pending = this.#pending.get(response.id)
		if (pending === undefined) return
		this.#pending.set(response.id, {
			request: pending.request,
			started: pending.started,
			response,
		})
	}

	#handleFailure(failure: BrowserRequestFailure): void {
		const pending = this.#pending.get(failure.id)
		if (pending === undefined) return
		this.#pending.delete(failure.id)
		this.#entries.push(
			buildBrowserHAREntry(
				pending,
				Math.max(0, Date.now() - pending.started),
				undefined,
				failure.error,
			),
		)
	}

	#handleFinish(id: string): void {
		this.#track(this.#complete(id))
	}

	async #handleReplay(route: Parameters<BrowserRouteHandler>[0]): Promise<void> {
		const entry = this.#archive?.log.entries.find(
			(candidate) =>
				candidate.request.url === route.request.url &&
				candidate.request.method === route.request.method,
		)
		if (entry === undefined || entry.response.status === 0) {
			if (this.#fallback) await route.continue()
			else await route.abort('Failed')
			return
		}
		const body =
			entry.response.content.text === undefined
				? undefined
				: entry.response.content.encoding === 'base64'
					? decodeBase64(entry.response.content.text)
					: entry.response.content.text
		if (entry.response.content.text !== undefined && body === undefined) {
			await route.abort('Failed')
			return
		}
		await route.fulfill({
			status: entry.response.status,
			phrase: entry.response.statusText,
			headers: browserHARHeadersToRecord(entry.response.headers),
			...(body !== undefined ? { body } : {}),
		})
	}

	async #complete(id: string): Promise<void> {
		const pending = this.#pending.get(id)
		if (pending === undefined) return
		this.#pending.delete(id)
		const body =
			this.#options?.content === true && pending.response !== undefined
				? await this.#readBody(id)
				: undefined
		this.#entries.push(
			buildBrowserHAREntry(pending, Math.max(0, Date.now() - pending.started), body),
		)
	}

	#track(task: Promise<void>): void {
		this.#tasks.add(task)
		void task
			.catch((error: unknown) => {
				if (this.#failure === undefined) this.#failure = error
			})
			.finally(() => this.#tasks.delete(task))
	}

	async #readBody(id: string): Promise<Uint8Array | undefined> {
		const body = await settle(() => this.#network.body(id))
		return body.success ? body.value : undefined
	}
}
