import type {
	BrowserDialogCategory,
	BrowserDialogInterface,
	BrowserDialogOptions,
	BrowserFrameInterface,
} from './types.js'
import { BrowserError } from './errors.js'
import { isString, literalOf, requiredOption, resolveOptions } from '@orkestrel/contract'

/**
 * Represents one JavaScript dialog awaiting a user decision.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * page.emitter.on('dialog', async (dialog) => {
 *   console.log(dialog.category, dialog.message, dialog.default)
 *   await dialog.accept()
 * })
 * await page.evaluate('setTimeout(() => alert("hello"), 0)')
 * await browser.destroy()
 * ```
 */
export class BrowserDialog implements BrowserDialogInterface {
	readonly #frame: BrowserFrameInterface
	readonly #category: BrowserDialogCategory
	readonly #message: string
	readonly #default: string
	#handled = false
	#handling = false

	constructor(frame: BrowserFrameInterface, options: BrowserDialogOptions) {
		const resolved = resolveOptions(options, {
			category: requiredOption(literalOf('alert', 'confirm', 'prompt', 'beforeunload')),
			message: requiredOption(isString),
			default: requiredOption(isString),
		})
		this.#frame = frame
		this.#category = resolved.category
		this.#message = resolved.message
		this.#default = resolved.default
	}

	get category(): BrowserDialogCategory {
		return this.#category
	}

	get message(): string {
		return this.#message
	}

	get default(): string {
		return this.#default
	}

	async accept(value?: string): Promise<void> {
		this.#assert()
		this.#handling = true
		try {
			await this.#frame.send('Page.handleJavaScriptDialog', {
				accept: true,
				promptText: value,
			})
			this.#handled = true
		} finally {
			this.#handling = false
		}
	}

	async dismiss(): Promise<void> {
		this.#assert()
		this.#handling = true
		try {
			await this.#frame.send('Page.handleJavaScriptDialog', { accept: false })
			this.#handled = true
		} finally {
			this.#handling = false
		}
	}

	#assert(): void {
		if (this.#handled || this.#handling) {
			throw new BrowserError('CLOSED', 'Browser dialog is already handled')
		}
	}
}
