import type { BrowserDOMSubmissionInterface } from './types.js'

/** Observes whether one form submission dispatches its submit event. */
export class BrowserDOMSubmission implements BrowserDOMSubmissionInterface {
	#submitted = false

	/** Reports whether the submit event fired. */
	get submitted(): boolean {
		return this.#submitted
	}

	/** Records that the submit event fired. */
	handleEvent(): void {
		this.#submitted = true
	}
}
