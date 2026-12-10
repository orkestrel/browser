import type {
	BrowserWebSocketEventMap,
	BrowserWebSocketFrame,
	BrowserWebSocketInterface,
	BrowserWebSocketOptions,
} from './types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import { Emitter } from '@orkestrel/emitter'
import { isFunction, isString, requiredOption, resolveOptions } from '@orkestrel/contract'

/**
 * Represents an observable WebSocket connection reconstructed from Network-domain events.
 *
 * @example
 * ```ts
 * import { BrowserWebSocket } from '@orkestrel/browser'
 * import type { BrowserWebSocketOptions } from '@orkestrel/browser'
 *
 * const drive: BrowserWebSocketOptions['drive'] = (driver) => {
 *   driver.transmit({ opcode: 1, data: 'ping', masked: true, timestamp: 0 })
 *   driver.close(0)
 * }
 * const socket = new BrowserWebSocket({ id: 'socket-1', url: 'wss://example.com/socket', drive })
 * console.log(socket.id, socket.url)
 * ```
 */
export class BrowserWebSocket implements BrowserWebSocketInterface {
	readonly #emitter: Emitter<BrowserWebSocketEventMap>
	readonly #id: string
	readonly #url: string
	#closed = false

	constructor(options: BrowserWebSocketOptions) {
		const resolved = resolveOptions(options, {
			id: requiredOption(isString),
			url: requiredOption(isString),
			drive: requiredOption(isFunction),
		})
		this.#id = resolved.id
		this.#url = resolved.url
		this.#emitter = new Emitter()
		resolved.drive({
			receive: this.#receive.bind(this),
			transmit: this.#transmit.bind(this),
			fail: this.#fail.bind(this),
			close: this.#close.bind(this),
		})
	}

	get emitter(): EmitterInterface<BrowserWebSocketEventMap> {
		return this.#emitter
	}

	get id(): string {
		return this.#id
	}

	get url(): string {
		return this.#url
	}

	#receive(frame: BrowserWebSocketFrame): void {
		if (!this.#closed) this.#emitter.emit('receive', frame)
	}

	#transmit(frame: BrowserWebSocketFrame): void {
		if (!this.#closed) this.#emitter.emit('transmit', frame)
	}

	#fail(message: string): void {
		if (!this.#closed) this.#emitter.emit('error', message)
	}

	#close(timestamp: number): void {
		if (this.#closed) return
		this.#closed = true
		this.#emitter.emit('close', timestamp)
		this.#emitter.destroy()
	}
}
