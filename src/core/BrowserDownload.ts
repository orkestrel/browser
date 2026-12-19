import type {
	BrowserDownloadEventMap,
	BrowserDownloadInput,
	BrowserDownloadInterface,
	BrowserDownloadProgress,
	BrowserDownloadStatus,
	CDPClientInterface,
} from './types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import { Emitter } from '@orkestrel/emitter'
import {
	isFunction,
	isString,
	optionalOption,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'

/**
 * Represents one Chromium download and its progress lifecycle.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com/files' })
 * page.emitter.on('download', (download) => {
 *   download.emitter.on('complete', (path) => console.log(download.name, path))
 *   console.log(download.id, download.url, download.status)
 * })
 * await (await page.elements.find({ css: 'a[download]' }))[0]?.click()
 * await browser.destroy()
 * ```
 */
export class BrowserDownload implements BrowserDownloadInterface {
	readonly #client: CDPClientInterface
	readonly #context: BrowserDownloadInput['context']
	readonly #emitter: Emitter<BrowserDownloadEventMap>
	readonly #id: string
	readonly #url: string
	readonly #name: string
	#status: BrowserDownloadStatus = 'pending'
	#received = 0
	#total = 0
	#path: string | undefined

	constructor(client: CDPClientInterface, input: BrowserDownloadInput) {
		const resolved = resolveOptions(input, {
			id: requiredOption(isString),
			url: requiredOption(isString),
			name: requiredOption(isString),
			context: optionalOption(isString),
			drive: optionalOption(isFunction),
		})
		this.#client = client
		this.#context = resolved.context
		this.#id = resolved.id
		this.#url = resolved.url
		this.#name = resolved.name
		this.#emitter = new Emitter()
		resolved.drive?.(this.#update.bind(this))
	}

	get emitter(): EmitterInterface<BrowserDownloadEventMap> {
		return this.#emitter
	}

	get id(): string {
		return this.#id
	}

	get url(): string {
		return this.#url
	}

	get name(): string {
		return this.#name
	}

	get status(): BrowserDownloadStatus {
		return this.#status
	}

	get received(): number {
		return this.#received
	}

	get total(): number {
		return this.#total
	}

	get path(): string | undefined {
		return this.#path
	}

	async abort(): Promise<void> {
		if (this.#status !== 'pending') return
		const params: Record<string, unknown> = { guid: this.#id }
		if (this.#context !== undefined) params['browserContextId'] = this.#context
		await this.#client.send('Browser.cancelDownload', params)
	}

	#update(progress: BrowserDownloadProgress): void {
		if (this.#status !== 'pending') return
		this.#received = progress.received
		this.#total = progress.total
		this.#path = progress.path
		if (progress.status !== 'pending') this.#status = progress.status
		this.#emitter.emit('progress', this.#received, this.#total)
		if (progress.status === 'complete') {
			this.#emitter.emit('complete', this.#path)
			this.#emitter.destroy()
		} else if (progress.status === 'aborted') {
			this.#emitter.emit('abort')
			this.#emitter.destroy()
		}
	}
}
