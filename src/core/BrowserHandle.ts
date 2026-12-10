import type {
	BrowserCallOptions,
	BrowserHandleInterface,
	BrowserHandleOptions,
	CDPClientInterface,
} from './types.js'
import { BrowserError } from './errors.js'
import { readEvaluationResult } from './helpers.js'
import { isRecord, isString, requiredOption, resolveOptions } from '@orkestrel/contract'

/**
 * Represents one retained remote object in a frame execution context.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const handle = await page.handle('document.body')
 * console.log(await handle.call('function() { return this.tagName }'))
 * await handle.destroy()
 * await browser.destroy()
 * ```
 */
export class BrowserHandle implements BrowserHandleInterface {
	readonly #client: CDPClientInterface
	readonly #session: string
	readonly #id: string
	#destroyed = false

	constructor(client: CDPClientInterface, options: BrowserHandleOptions) {
		const resolved = resolveOptions(options, {
			session: requiredOption(isString),
			id: requiredOption(isString),
		})
		this.#client = client
		this.#session = resolved.session
		this.#id = resolved.id
	}

	get id(): string {
		return this.#id
	}

	async value(options?: BrowserCallOptions): Promise<unknown> {
		return await this.call('function() { return this }', undefined, options)
	}

	async call(
		declaration: string,
		args?: readonly unknown[],
		options?: BrowserCallOptions,
	): Promise<unknown> {
		this.#assert()
		const result = await this.#client.send(
			'Runtime.callFunctionOn',
			{
				objectId: this.#id,
				functionDeclaration: declaration,
				arguments: args?.map((value) => ({ value })),
				awaitPromise: true,
				returnByValue: true,
			},
			{ session: this.#session, ...options },
		)
		return readEvaluationResult(result)
	}

	async property(
		name: string,
		options?: BrowserCallOptions,
	): Promise<BrowserHandleInterface | undefined> {
		this.#assert()
		const result = await this.#client.send(
			'Runtime.callFunctionOn',
			{
				objectId: this.#id,
				functionDeclaration: 'function(name) { return this[name] }',
				arguments: [{ value: name }],
				awaitPromise: true,
				returnByValue: false,
			},
			{ session: this.#session, ...options },
		)
		if (!isRecord(result) || !isRecord(result['result'])) return undefined
		const id = result['result']['objectId']
		return isString(id)
			? new BrowserHandle(this.#client, { session: this.#session, id })
			: undefined
	}

	async properties(options?: BrowserCallOptions): Promise<Readonly<Record<string, unknown>>> {
		const value = await this.call(
			'function() { const values = {}; for (const key of Object.keys(this)) values[key] = this[key]; return values }',
			undefined,
			options,
		)
		if (!isRecord(value)) {
			throw new BrowserError('PROTOCOL', 'Browser handle properties did not resolve to an object')
		}
		return value
	}

	async destroy(): Promise<void> {
		if (this.#destroyed) return
		this.#destroyed = true
		if (!this.#client.connected) return
		try {
			await this.#client.send(
				'Runtime.releaseObject',
				{ objectId: this.#id },
				{
					session: this.#session,
				},
			)
		} catch {
			// The execution context may already be gone.
		}
	}

	#assert(): void {
		if (this.#destroyed) throw new BrowserError('CLOSED', 'Browser handle is destroyed')
		if (!this.#client.connected) throw new BrowserError('CLOSED', 'Browser handle is disconnected')
	}
}
