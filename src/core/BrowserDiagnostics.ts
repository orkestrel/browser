import type {
	BrowserCoverageInterface,
	BrowserDiagnosticsInterface,
	BrowserDiagnosticsOptions,
	BrowserFrameInterface,
	BrowserPerformanceInterface,
	BrowserProfilerInterface,
	BrowserTraceInterface,
} from './types.js'
import { BrowserCoverage } from './BrowserCoverage.js'
import { BrowserPerformance } from './BrowserPerformance.js'
import { BrowserProfiler } from './BrowserProfiler.js'
import { BrowserTrace } from './BrowserTrace.js'

/**
 * Groups the tracing, coverage, performance, and profiler classes beneath one page.
 *
 * @remarks The owner exposes this entity through `page.diagnostics`.
 *
 * @example
 * ```ts
 * import { createBrowser } from '@orkestrel/browser/server'
 *
 * const browser = createBrowser({ headless: true })
 * await browser.connect()
 * const page = await browser.create({ url: 'https://example.com' })
 * const { trace, coverage, performance, profiler } = page.diagnostics
 * console.log(trace.active, typeof coverage.destroy, typeof performance.destroy, typeof profiler.destroy)
 * await page.diagnostics.destroy()
 * await browser.destroy()
 * ```
 */
export class BrowserDiagnostics implements BrowserDiagnosticsInterface {
	readonly #trace: BrowserTrace
	readonly #coverage: BrowserCoverage
	readonly #performance: BrowserPerformance
	readonly #profiler: BrowserProfiler

	constructor(frame: BrowserFrameInterface, options?: BrowserDiagnosticsOptions) {
		this.#trace = new BrowserTrace(frame, options)
		this.#coverage = new BrowserCoverage(frame)
		this.#performance = new BrowserPerformance(frame)
		this.#profiler = new BrowserProfiler(frame)
	}

	get trace(): BrowserTraceInterface {
		return this.#trace
	}

	get coverage(): BrowserCoverageInterface {
		return this.#coverage
	}

	get performance(): BrowserPerformanceInterface {
		return this.#performance
	}

	get profiler(): BrowserProfilerInterface {
		return this.#profiler
	}

	async destroy(): Promise<void> {
		await this.#trace.destroy()
		await this.#coverage.destroy()
		await this.#profiler.destroy()
	}
}
