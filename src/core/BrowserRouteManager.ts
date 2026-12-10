import type {
	BrowserRouteDefinition,
	BrowserRouteHandler,
	BrowserRouteManagerInterface,
	BrowserRouteManagerOptions,
	BrowserRouteQuery,
} from './types.js'

/**
 * Manages the routes owned by a page network and synchronizes its Fetch configuration.
 *
 * @example
 * ```ts
 * import { BrowserRouteManager } from '@orkestrel/browser'
 * import type { BrowserRouteDefinition } from '@orkestrel/browser'
 *
 * const definitions: BrowserRouteDefinition[] = []
 * const routes = new BrowserRouteManager(definitions, {
 *   start: async () => undefined,
 *   configure: async () => undefined,
 * })
 * const handler = async () => undefined
 * await routes.add({ url: '*' }, handler)
 * console.log(definitions.length)
 * await routes.clear()
 * console.log(definitions.length)
 * ```
 */
export class BrowserRouteManager implements BrowserRouteManagerInterface {
	readonly #definitions: BrowserRouteDefinition[]
	readonly #start: BrowserRouteManagerOptions['start']
	readonly #configure: BrowserRouteManagerOptions['configure']

	constructor(definitions: BrowserRouteDefinition[], options: BrowserRouteManagerOptions) {
		this.#definitions = definitions
		this.#start = options.start
		this.#configure = options.configure
	}

	async add(query: BrowserRouteQuery, handler: BrowserRouteHandler): Promise<void> {
		await this.#start()
		const definition = { query: { ...query }, handler }
		this.#definitions.push(definition)
		try {
			await this.#configure()
		} catch (error) {
			const index = this.#definitions.indexOf(definition)
			if (index !== -1) this.#definitions.splice(index, 1)
			throw error
		}
	}

	async remove(handler: BrowserRouteHandler): Promise<void> {
		const count = this.#definitions.length
		for (const offset of Array.prototype.keys.call({ length: count })) {
			const index = count - 1 - offset
			if (this.#definitions[index]?.handler === handler) this.#definitions.splice(index, 1)
		}
		await this.#configure()
	}

	async clear(): Promise<void> {
		this.#definitions.length = 0
		await this.#configure()
	}
}
