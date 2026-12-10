import type {
	BrowserFileChooserInterface,
	BrowserFileChooserOptions,
	BrowserFrameInterface,
} from './types.js'
import { BrowserError } from './errors.js'
import {
	defaultOption,
	isBoolean,
	isInteger,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'

/**
 * Represents one intercepted file input selection.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com/upload' })
 * page.emitter.on('chooser', async (chooser) => {
 *   console.log(chooser.multiple)
 *   await chooser.upload(['./report.pdf'])
 * })
 * await (await page.elements.find({ css: 'input[type=file]' }))[0]?.click()
 * await browser.destroy()
 * ```
 */
export class BrowserFileChooser implements BrowserFileChooserInterface {
	readonly #frame: BrowserFrameInterface
	readonly #backend: number
	readonly #multiple: boolean
	#handled = false
	#handling = false

	constructor(frame: BrowserFrameInterface, options: BrowserFileChooserOptions) {
		const resolved = resolveOptions(options, {
			backend: requiredOption(isInteger),
			multiple: defaultOption(isBoolean, false),
		})
		this.#frame = frame
		this.#backend = resolved.backend
		this.#multiple = resolved.multiple
	}

	get multiple(): boolean {
		return this.#multiple
	}

	async upload(files: readonly string[]): Promise<void> {
		this.#assert()
		if (!this.#multiple && files.length > 1) {
			throw new BrowserError('ARGUMENT', 'Single file chooser cannot accept multiple files')
		}
		this.#handling = true
		try {
			await this.#frame.send('DOM.setFileInputFiles', {
				backendNodeId: this.#backend,
				files: [...files],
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
			await this.#frame.send('DOM.setFileInputFiles', {
				backendNodeId: this.#backend,
				files: [],
			})
			this.#handled = true
		} finally {
			this.#handling = false
		}
	}

	#assert(): void {
		if (this.#handled || this.#handling) {
			throw new BrowserError('CLOSED', 'Browser file chooser is already handled')
		}
	}
}
