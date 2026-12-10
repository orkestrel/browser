import type {
	BrowserPermissionManagerInterface,
	BrowserPermissionManagerOptions,
	CDPClientInterface,
} from './types.js'
import { isString, optionalOption, resolveOptions } from '@orkestrel/contract'

/**
 * Applies permission overrides isolated to one browser context.
 *
 * @remarks The owner exposes this entity through `context.permissions`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const context = await browser.isolate()
 * await context.permissions.grant(['geolocation'], 'https://example.com')
 * await context.permissions.clear()
 * await browser.destroy()
 * ```
 */
export class BrowserPermissionManager implements BrowserPermissionManagerInterface {
	readonly #client: CDPClientInterface
	readonly #context: BrowserPermissionManagerOptions['context']

	constructor(client: CDPClientInterface, options?: BrowserPermissionManagerOptions) {
		const resolved = resolveOptions(options, { context: optionalOption(isString) })
		this.#client = client
		this.#context = resolved.context
	}

	async grant(permissions: readonly string[], origin?: string): Promise<void> {
		await this.#set(permissions, 'granted', origin)
	}

	async deny(permissions: readonly string[], origin?: string): Promise<void> {
		await this.#set(permissions, 'denied', origin)
	}

	async clear(): Promise<void> {
		const params: Record<string, unknown> = {}
		if (this.#context !== undefined) params['browserContextId'] = this.#context
		await this.#client.send('Browser.resetPermissions', params)
	}

	async #set(
		permissions: readonly string[],
		setting: 'granted' | 'denied',
		origin?: string,
	): Promise<void> {
		for (const name of permissions) {
			const params: Record<string, unknown> = {
				permission: { name },
				setting,
			}
			if (origin !== undefined) params['origin'] = origin
			if (this.#context !== undefined) params['browserContextId'] = this.#context
			await this.#client.send('Browser.setPermission', params)
		}
	}
}
