import type { BrowserFrameInterface, BrowserPoint, BrowserTouchInterface } from './types.js'
import { validateBrowserPoint } from './helpers.js'

/**
 * Sends trusted touch input through Chromium's CDP Input domain.
 *
 * @remarks The owner exposes this entity through `page.touch`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com', viewport: { width: 390, height: 844, touch: true } })
 * await page.touch.tap({ x: 40, y: 40 })
 * await browser.destroy()
 * ```
 */
export class BrowserTouch implements BrowserTouchInterface {
	readonly #frame: BrowserFrameInterface

	constructor(frame: BrowserFrameInterface) {
		this.#frame = frame
	}

	async tap(point: BrowserPoint): Promise<void> {
		validateBrowserPoint(point)
		const touch = { x: point.x, y: point.y }
		await this.#frame.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [touch],
		})
		try {
			await this.#frame.send('Input.dispatchTouchEvent', {
				type: 'touchEnd',
				touchPoints: [],
			})
		} catch (error) {
			await this.#frame
				.send('Input.dispatchTouchEvent', {
					type: 'touchCancel',
					touchPoints: [],
				})
				.catch(() => undefined)
			throw error
		}
	}
}
