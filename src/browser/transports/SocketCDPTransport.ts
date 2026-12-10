import type { CDPTransportEventMap, CDPTransportInterface } from '@src/core'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { SocketCDPTransportOptions } from '../types.js'
import {
	attempt,
	defaultOption,
	isFiniteNumber,
	isFunction,
	isJSONValue,
	isObject,
	isString,
	optionalOption,
	pickDefined,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { BROWSER_DEFAULT_TIMEOUT_MS, BrowserTransition, BrowserError } from '@src/core'

/**
 * Provides a raw CDP text transport over the browser's native `WebSocket`.
 *
 * @remarks
 * `start()` resolves on the socket's `open` event and rejects with a `BrowserError`
 * carrying `url` for a URL whose scheme is not `ws:` or `wss:`, for a URL the `WebSocket`
 * constructor refuses (one with a fragment), for a socket that fails or closes before it opens,
 * and at the `timeout` deadline. Concurrent and repeated `start()` and `close()`
 * calls share their active transition, and a later `start()` opens a fresh socket after the
 * prior one closes. A close the remote end initiates emits `close`. The driven Chromium must
 * allow the caller's origin through `--remote-allow-origins`.
 *
 * @example
 * ```ts
 * const transport = new SocketCDPTransport({ url: 'ws://127.0.0.1:9222/devtools/browser/abc' })
 * await transport.start()
 * await transport.close()
 * ```
 */
export class SocketCDPTransport implements CDPTransportInterface {
	readonly #emitter: Emitter<CDPTransportEventMap>
	readonly #url: string
	readonly #timeout: number
	readonly #starting = new BrowserTransition()
	readonly #closing = new BrowserTransition()
	#socket: WebSocket | undefined
	#opening: PromiseWithResolvers<void> | undefined

	constructor(options: SocketCDPTransportOptions) {
		const resolved = resolveOptions(
			options,
			{
				on: optionalOption(isObject),
				error: optionalOption(isFunction),
				url: requiredOption(isString),
				timeout: defaultOption(isFiniteNumber, BROWSER_DEFAULT_TIMEOUT_MS),
			},
			{ door: 'SocketCDPTransport' },
		)
		// The resolver validated each hook's kind; the typed originals feed the emitter.
		this.#emitter = new Emitter(pickDefined({ on: options.on, error: options.error }))
		this.#url = resolved.url
		this.#timeout = resolved.timeout
	}

	get emitter(): EmitterInterface<CDPTransportEventMap> {
		return this.#emitter
	}

	/** Opens the underlying connection. */
	async start(): Promise<void> {
		const closing = this.#closing.pending
		if (closing !== undefined) await closing
		if (this.#socket?.readyState === WebSocket.OPEN) return
		const active = this.#starting.pending
		if (active !== undefined) {
			await active
			return
		}
		await this.#starting.execute(this.#start.bind(this))
	}

	/** Writes one raw text frame to the connection. */
	async send(data: string): Promise<void> {
		const socket = this.#socket
		if (socket === undefined || socket.readyState !== WebSocket.OPEN) {
			throw new BrowserError('CONNECTION', 'Socket CDP transport is not open', { url: this.#url })
		}
		socket.send(data)
	}

	/** Closes the underlying connection and releases its resources. */
	async close(): Promise<void> {
		await this.#closing.execute(this.#close.bind(this))
	}

	async #start(): Promise<void> {
		const parsed = attempt(() => new URL(this.#url))
		if (!parsed.success) {
			throw new BrowserError('CONNECTION', `Socket CDP URL is invalid: ${this.#url}`, {
				url: this.#url,
				error: isJSONValue(parsed.error) ? parsed.error : String(parsed.error),
			})
		}
		if (parsed.value.protocol !== 'ws:' && parsed.value.protocol !== 'wss:') {
			throw new BrowserError(
				'CONNECTION',
				`Socket CDP connection requires a ws: or wss: URL: ${this.#url}`,
				{ url: this.#url },
			)
		}
		const created = attempt(() => new WebSocket(this.#url))
		if (!created.success) {
			throw new BrowserError('CONNECTION', `Socket CDP connection to ${this.#url} could not open`, {
				url: this.#url,
				error: isJSONValue(created.error) ? created.error : String(created.error),
			})
		}
		const socket = created.value
		this.#socket = socket
		const opened = Promise.withResolvers<void>()
		this.#opening = opened
		const release = new AbortController()
		const options = { signal: release.signal }
		socket.addEventListener('open', () => opened.resolve(), options)
		socket.addEventListener('error', () => opened.reject(this.#refuse('failed')), options)
		socket.addEventListener(
			'close',
			() => opened.reject(this.#refuse('closed before it opened')),
			options,
		)
		const timer = setTimeout(() => {
			opened.reject(this.#refuse(`timed out after ${this.#timeout}ms`))
		}, this.#timeout)
		try {
			await opened.promise
		} catch (error) {
			if (this.#socket === socket) this.#socket = undefined
			socket.close()
			throw error
		} finally {
			if (this.#opening === opened) this.#opening = undefined
			clearTimeout(timer)
			release.abort()
		}
		this.#bind(socket)
	}

	async #close(): Promise<void> {
		this.#opening?.reject(this.#refuse('was closed before it finished connecting'))
		const socket = this.#socket
		this.#socket = undefined
		if (socket === undefined || socket.readyState === WebSocket.CLOSED) {
			await this.#starting.pending?.catch(() => undefined)
			return
		}
		const closed = Promise.withResolvers<void>()
		socket.addEventListener('close', () => closed.resolve(), { once: true })
		socket.close()
		await this.#starting.pending?.catch(() => undefined)
		await closed.promise
	}

	#bind(socket: WebSocket): void {
		socket.binaryType = 'arraybuffer'
		socket.addEventListener('message', (event) => {
			const data: unknown = event.data
			if (isString(data)) this.#emitter.emit('message', data)
			else if (data instanceof ArrayBuffer)
				this.#emitter.emit('message', new TextDecoder().decode(data))
		})
		socket.addEventListener('close', () => {
			if (this.#socket === socket) this.#socket = undefined
			this.#emitter.emit('close')
		})
		socket.addEventListener('error', () => {
			this.#emitter.emit('error', this.#refuse('failed'))
		})
	}

	#refuse(reason: string): BrowserError {
		return new BrowserError('CONNECTION', `Socket CDP connection to ${this.#url} ${reason}`, {
			url: this.#url,
		})
	}
}
