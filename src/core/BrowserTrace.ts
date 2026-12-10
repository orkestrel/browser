import type {
	BrowserDiagnosticsOptions,
	BrowserFrameInterface,
	BrowserTraceInterface,
	BrowserTraceOptions,
	BrowserTraceResult,
} from './types.js'
import { BrowserTraceCapture } from './BrowserTraceCapture.js'
import { BrowserError } from './errors.js'
import { pickDefined } from '@orkestrel/contract'

/**
 * Captures Chromium traces streamed through the IO domain.
 *
 * @remarks The owner exposes this entity through `page.diagnostics.trace`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * await page.diagnostics.trace.start({ screenshots: true })
 * const result = await page.diagnostics.trace.stop()
 * console.log(result.bytes.length)
 * await browser.destroy()
 * ```
 */
export class BrowserTrace implements BrowserTraceInterface {
	readonly #frame: BrowserFrameInterface
	readonly #writer: BrowserDiagnosticsOptions['writer']
	#capture: BrowserTraceCapture | undefined

	constructor(frame: BrowserFrameInterface, options?: BrowserDiagnosticsOptions) {
		this.#frame = frame
		this.#writer = options?.writer
	}

	get active(): boolean {
		return this.#capture?.active === true
	}

	async start(options?: BrowserTraceOptions): Promise<void> {
		const previous = this.#capture
		if (previous !== undefined && !previous.closed)
			throw new BrowserError('ARGUMENT', 'Browser tracing is already active')
		const capture = new BrowserTraceCapture(
			this.#frame,
			pickDefined({ ...options, writer: this.#writer }),
		)
		this.#capture = capture
		if (previous !== undefined) await previous.ended
		await capture.start()
	}

	async stop(): Promise<BrowserTraceResult> {
		const capture = this.#capture
		if (capture?.active !== true)
			throw new BrowserError('ARGUMENT', 'Browser tracing is not active')
		return capture.stop()
	}

	async destroy(): Promise<void> {
		if (!this.active) return
		await this.stop().catch(() => undefined)
	}
}
