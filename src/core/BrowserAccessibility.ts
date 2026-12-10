import type {
	BrowserAccessibilityInterface,
	BrowserAccessibilityOptions,
	BrowserAccessibilitySnapshot,
	BrowserFrameInterface,
} from './types.js'
import { readBrowserAccessibility, validateBrowserAccessibilityOptions } from './helpers.js'

/**
 * Captures Chromium Accessibility-domain snapshots for one page.
 *
 * @remarks The owner exposes this entity through `page.accessibility`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const snapshot = await page.accessibility.snapshot()
 * console.log(snapshot.roots.length, snapshot.nodes.length)
 * await browser.destroy()
 * ```
 */
export class BrowserAccessibility implements BrowserAccessibilityInterface {
	readonly #frame: BrowserFrameInterface

	constructor(frame: BrowserFrameInterface) {
		this.#frame = frame
	}

	async snapshot(options?: BrowserAccessibilityOptions): Promise<BrowserAccessibilitySnapshot> {
		validateBrowserAccessibilityOptions(options)
		await this.#frame.send('Accessibility.enable')
		try {
			const result =
				options?.root === undefined
					? await this.#frame.send('Accessibility.getFullAXTree', {
							depth: options?.depth,
							frameId: this.#frame.id,
						})
					: await this.#frame.send('Accessibility.getPartialAXTree', {
							backendNodeId: options.root,
							fetchRelatives: true,
						})
			return readBrowserAccessibility(result)
		} finally {
			await this.#frame.send('Accessibility.disable').catch(() => undefined)
		}
	}
}
