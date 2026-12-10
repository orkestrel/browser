import type { BrowserPageInterface, BrowserPopupArrivalsInterface } from './types.js'

/**
 * Retains popup arrivals for one action.
 *
 * @remarks
 * The popups announced while an action holds a popup record, with their openers; the action
 * moves the view itself, and the rest follow when it ends.
 *
 * @example
 * ```ts
 * import { BrowserPopupArrivals } from '@orkestrel/browser'
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const opener = await browser.create({ url: 'https://example.com' })
 * const popup = await browser.create({ url: 'https://example.com/popup' })
 * const arrivals = new BrowserPopupArrivals()
 * arrivals.admit(opener, popup)
 * console.log(arrivals.entries.length)
 * await browser.destroy()
 * ```
 */
export class BrowserPopupArrivals implements BrowserPopupArrivalsInterface {
	readonly #entries: Array<readonly [opener: BrowserPageInterface, popup: BrowserPageInterface]> =
		[]

	get entries(): ReadonlyArray<
		readonly [opener: BrowserPageInterface, popup: BrowserPageInterface]
	> {
		return this.#entries
	}

	admit(opener: BrowserPageInterface, popup: BrowserPageInterface): void {
		this.#entries.push([opener, popup])
	}
}
