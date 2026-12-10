import type {
	BrowserBindingHandler,
	BrowserFrameInterface,
	BrowserScriptManagerInterface,
} from './types.js'
import {
	compileBrowserBindingCleanup,
	compileBrowserBindingResult,
	compileBrowserBindingSource,
} from './compilers.js'
import { readBrowserScriptIdentifier } from './helpers.js'
import { parseBrowserBindingCall } from './parsers.js'
import { BrowserError } from './errors.js'

/**
 * Installs new-document scripts and promise-based host functions for one page.
 *
 * @remarks The owner exposes this entity through `page.scripts`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'about:blank' })
 * await page.scripts.expose('double', (value) => Number(value) * 2)
 * const id = await page.scripts.add('window.ready = true')
 * await page.navigate('https://example.com')
 * await page.scripts.remove(id)
 * await browser.destroy()
 * ```
 */
export class BrowserScriptManager implements BrowserScriptManagerInterface {
	readonly #frame: BrowserFrameInterface
	readonly #bindings: Map<string, BrowserBindingHandler> = new Map()
	readonly #scripts: Map<
		string,
		{
			readonly source: string
			readonly binding: string | undefined
		}
	> = new Map()
	#subscribed = false
	#destroyed = false
	readonly #bindingHandler = this.#handleBinding.bind(this)

	constructor(frame: BrowserFrameInterface) {
		this.#frame = frame
	}

	async add(source: string): Promise<string> {
		this.#assert()
		const result = await this.#frame.send('Page.addScriptToEvaluateOnNewDocument', { source })
		const id = readBrowserScriptIdentifier(result)
		this.#scripts.set(id, { source, binding: undefined })
		try {
			await this.#frame.evaluate(`(() => { ${source}\n })()`)
			return id
		} catch (error) {
			await this.#frame
				.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id })
				.catch(() => undefined)
			this.#scripts.delete(id)
			throw error
		}
	}

	async remove(id: string): Promise<void> {
		this.#assert()
		if (!this.#scripts.has(id)) return
		await this.#frame.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id })
		this.#scripts.delete(id)
	}

	async expose(name: string, handler: BrowserBindingHandler): Promise<void> {
		this.#assert()
		if (!/^[$A-Z_a-z][$\w]*$/.test(name)) {
			throw new BrowserError(
				'ARGUMENT',
				'Browser binding name must be a valid JavaScript identifier',
				{
					name,
				},
			)
		}
		if (this.#bindings.has(name)) {
			throw new BrowserError('ARGUMENT', 'Browser binding already exists', { name })
		}
		const subscribed = this.#subscribed
		if (!subscribed) {
			await this.#frame.subscribe('Runtime.bindingCalled', this.#bindingHandler)
			this.#subscribed = true
		}
		try {
			await this.#frame.send('Runtime.addBinding', { name })
			try {
				const id = await this.add(compileBrowserBindingSource(name))
				const entry = this.#scripts.get(id)
				if (entry === undefined) {
					throw new BrowserError('PROTOCOL', 'Browser binding script registration was lost', {
						name,
					})
				}
				this.#scripts.set(id, { source: entry.source, binding: name })
				this.#bindings.set(name, handler)
			} catch (error) {
				await this.#frame.send('Runtime.removeBinding', { name }).catch(() => undefined)
				throw error
			}
		} catch (error) {
			if (!subscribed && this.#bindings.size === 0) {
				await this.#frame
					.unsubscribe('Runtime.bindingCalled', this.#bindingHandler)
					.catch(() => undefined)
				this.#subscribed = false
			}
			throw error
		}
	}

	async revoke(name: string): Promise<void> {
		this.#assert()
		if (!this.#bindings.has(name)) return
		for (const [id, entry] of this.#scripts) {
			if (entry.binding !== name) continue
			await this.#frame.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id })
			this.#scripts.delete(id)
		}
		await this.#frame.evaluate(compileBrowserBindingCleanup(name))
		await this.#frame.send('Runtime.removeBinding', { name })
		this.#bindings.delete(name)
	}

	async destroy(): Promise<void> {
		if (this.#destroyed) return
		for (const name of [...this.#bindings.keys()]) {
			await this.revoke(name).catch(() => undefined)
		}
		for (const id of [...this.#scripts.keys()]) {
			await this.remove(id).catch(() => undefined)
		}
		if (this.#subscribed) {
			await this.#frame
				.unsubscribe('Runtime.bindingCalled', this.#bindingHandler)
				.catch(() => undefined)
		}
		this.#subscribed = false
		this.#destroyed = true
	}

	async #call(params: Readonly<Record<string, unknown>>): Promise<void> {
		const call = parseBrowserBindingCall(params)
		if (call === undefined) return
		const handler = this.#bindings.get(call.name)
		if (handler === undefined) return
		try {
			const value = await handler(...call.args)
			await this.#frame.send('Runtime.evaluate', {
				expression: compileBrowserBindingResult(call.name, call.id, true, value),
				contextId: call.context,
				awaitPromise: true,
			})
		} catch (error) {
			await this.#frame.send('Runtime.evaluate', {
				expression: compileBrowserBindingResult(call.name, call.id, false, String(error)),
				contextId: call.context,
				awaitPromise: true,
			})
		}
	}

	#handleBinding(params: Readonly<Record<string, unknown>>): void {
		void this.#call(params).catch(() => undefined)
	}

	#assert(): void {
		if (this.#destroyed) throw new BrowserError('CLOSED', 'Browser script manager is destroyed')
	}
}
