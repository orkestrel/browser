import type { JSONValue } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { HTMLInterface } from '@orkestrel/html'
import type {
	ToolCall,
	ToolContext,
	ToolInterface,
	ToolManagerInterface,
	ToolResult,
} from '@orkestrel/tool'

// === Browser errors

/**
 * Identifies a browser refusal, lifecycle failure, or protocol failure.
 *
 * @remarks
 * `TOOLSET_SETTLED` and `TOOLSET_RECEIPT` stop internal toolset work.
 * Callers receive their resulting receipt rather than these internal signals.
 */
export type BrowserErrorCode =
	| 'ARGUMENT'
	| 'CAPTURE_UNAVAILABLE'
	| 'CAPTURE_UNTRUSTED'
	| 'CLOSED'
	| 'CONNECTION'
	| 'DISCONNECTED'
	| 'DOCUMENT'
	| 'DOCUMENT_DESTROYED'
	| 'DOCUMENT_OWN'
	| 'DOCUMENT_SUBMIT'
	| 'ELEMENT'
	| 'ELEMENT_QUERY'
	| 'HAR'
	| 'STORE_ACCESS'
	| 'JOURNEY_AMBIGUOUS'
	| 'JOURNEY_DIALOG'
	| 'JOURNEY_EDIT'
	| 'JOURNEY_EMPTY'
	| 'STORE_FILE'
	| 'STORE_FORMAT'
	| 'JOURNEY_GAP'
	| 'JOURNEY_INPUT'
	| 'JOURNEY_INVALID'
	| 'STORE_LOCKED'
	| 'JOURNEY_MISSING'
	| 'STORE_PATH'
	| 'JOURNEY_PLACEMENT'
	| 'JOURNEY_READONLY'
	| 'JOURNEY_RECORDING'
	| 'JOURNEY_SAVED'
	| 'JOURNEY_STALE'
	| 'JOURNEY_TARGET'
	| 'JSON'
	| 'NAVIGATION'
	| 'PROTOCOL'
	| 'REMOTE'
	| 'RESULT_LIMIT'
	| 'SERVER_BUSY'
	| 'SERVER_CRASH'
	| 'SERVER_ENVIRONMENT'
	| 'SERVER_EXHAUSTED'
	| 'SERVER_HOLDER'
	| 'SERVER_LAUNCH'
	| 'SERVER_SWEEP'
	| 'SERVER_TEARDOWN'
	| 'SERVER_UNAVAILABLE'
	| 'SERVER_UNRESOLVED'
	| 'STEP'
	| 'TARGET_HELD'
	| 'TIMEOUT'
	| 'TOOLSET_BUSY'
	| 'TOOLSET_CAPTURE'
	| 'TOOLSET_CONTEXT'
	| 'TOOLSET_DIALOG'
	| 'TOOLSET_LIMIT'
	| 'TOOLSET_OBSERVE'
	| 'TOOLSET_PAGE'
	| 'TOOLSET_RECEIPT'
	| 'TOOLSET_RESERVED'
	| 'TOOLSET_ROLE'
	| 'TOOLSET_SCHEME'
	| 'TOOLSET_SETTLED'
	| 'TOOLSET_TAB'

/** Checks error metadata while retaining non-finite numbers that describe refused inputs. */
export interface BrowserErrorContextInterface {
	/**
	 * Reports whether `value` is an object or function whose values, at every depth, are `null`,
	 * strings, booleans, numbers, arrays, or records of the same; a cycle reads as invalid.
	 */
	matches(value: unknown): boolean
}

// === CDP transport

/**
 * Maps the events emitted by a {@link CDPTransportInterface} — the raw text pipe a
 * {@link CDPClientInterface} sends and receives JSON-RPC frames over.
 *
 * @remarks
 * `message` carries one raw text frame; `close` signals the underlying
 * connection ended; `error` carries a transport-level fault (unknown shape —
 * narrow before use).
 */
export type CDPTransportEventMap = {
	readonly message: readonly [data: string]
	readonly close: readonly []
	readonly error: readonly [error: unknown]
}

/**
 * Represents the text pipe a `CDPClient` sends and receives JSON-RPC frames over.
 *
 * @remarks
 * The transport owns the connection (WebSocket, pipe, or any other duplex
 * channel) and the endpoint URL; it does no JSON framing of its own — that
 * stays in {@link CDPClientInterface}. Environment-specific transports
 * (a Node `WebSocket`, a browser `WebSocket`) live outside core and satisfy
 * this contract.
 */
export interface CDPTransportInterface {
	readonly emitter: EmitterInterface<CDPTransportEventMap>
	/** Opens the underlying connection. */
	start(): Promise<void>
	/**
	 * Writes one raw text frame to the connection. Throws a coded `BrowserError`
	 * carrying the transport `url` when called before the connection opens or after it closes.
	 */
	send(data: string): Promise<void>
	/** Closes the underlying connection and releases its resources. */
	close(): Promise<void>
}

// === CDP client

/**
 * Maps the events a {@link CDPClientInterface} emits.
 *
 * @remarks
 * `connect` fires after the transport started and dispatch began; `close`
 * fires after an explicit teardown, including one that interrupted a
 * pending `connect()`; `drop` fires when the transport ended without a
 * close request; `error` carries a transport-level fault (unknown shape —
 * narrow before use).
 */
export type CDPClientEventMap = {
	readonly connect: readonly []
	readonly close: readonly []
	readonly drop: readonly []
	readonly error: readonly [error: unknown]
}

/**
 * Describes the options for creating a `CDPClient` instance.
 *
 * @remarks
 * - `transport` — the text pipe the client sends/receives JSON-RPC frames over
 * - `timeout` — ms before a pending request or connection attempt fails (default from constants)
 * - `on` — initial event listeners wired at construction
 * - `error` — receives a throwing subscriber's error on both dispatch paths:
 *   a CDP event subscriber's throw arrives with the CDP method that raised it,
 *   and a lifecycle subscriber's throw arrives with the lifecycle event name
 *   (`connect`, `close`, `drop`, `error`) as the second argument. Without it a
 *   broken handler fails silently, because a throwing subscriber is never
 *   allowed to reach its siblings or the dispatch loop
 */
export interface CDPClientOptions {
	readonly transport: CDPTransportInterface
	readonly timeout?: number
	readonly on?: EmitterHooks<CDPClientEventMap>
	readonly error?: EmitterErrorHandler
}

/**
 * Describes the options for one CDP method call.
 *
 * @remarks
 * - `session` — scope the call to one attached CDP session
 * - `timeout` — ms before this one request fails, overriding the client-wide default
 * - `signal` — aborts this one request; the promise rejects with `signal.reason`
 */
export interface CDPSendOptions {
	readonly session?: string
	readonly timeout?: number
	readonly signal?: AbortSignal
}

/** Receives a subscribed CDP event with its params record. */
export type CDPHandler = (params: Readonly<Record<string, unknown>>) => void

/**
 * Represents one entry of the CDP `Target.getTargets` result.
 *
 * @remarks
 * `category` mirrors the protocol's `type` field — `'page'`, `'worker'`,
 * `'browser'`, and the rest of Chromium's target categories.
 */
export interface CDPTarget {
	readonly id: string
	readonly category: string
	readonly title: string
	readonly url: string
}

/**
 * Provides a lightweight Chrome DevTools Protocol client over a {@link CDPTransportInterface}.
 *
 * @remarks
 * - `emitter` — subscribe to the client's own connection lifecycle
 * - `connected` — true while the transport is active
 * - `connect` — start the transport and begin dispatching
 * - `reconnect` — close and re-establish the transport
 * - `send` — issue a CDP method call, optionally session-scoped, optionally
 *   bounded by a per-call timeout that overrides the client-wide default for
 *   this one request
 * - `subscribe` / `unsubscribe` — register/remove a handler for a CDP event,
 *   optionally session-scoped
 * - `close` — tear down the transport and reject all pending requests
 */
export interface CDPClientInterface {
	readonly emitter: EmitterInterface<CDPClientEventMap>
	readonly connected: boolean
	/** Starts the transport and begins dispatching. Idempotent. */
	connect(): Promise<void>
	/** Closes the transport and re-establishes it. */
	reconnect(): Promise<void>
	/**
	 * Issues a CDP method call with optional params and a trailing `CDPSendOptions` carrying
	 * the `session` to scope it to, a per-call `timeout` overriding the client-wide
	 * default, and a `signal` that aborts the call; rejects on timeout or abort.
	 */
	send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		options?: CDPSendOptions,
	): Promise<unknown>
	/** Registers a handler for a CDP event, optionally session-scoped. */
	subscribe(method: string, handler: CDPHandler, session?: string): void
	/** Removes a handler for a CDP event, optionally session-scoped. */
	unsubscribe(method: string, handler: CDPHandler, session?: string): void
	/** Tears down the transport and rejects every pending request. */
	close(): Promise<void>
}

// === Browser transition

/** Runs the work one {@link BrowserTransitionInterface} transition performs. */
export type BrowserTransitionFunction<T> = () => Promise<T>

/**
 * Represents one asynchronous transition shared by every caller that arrives while it runs.
 *
 * @remarks
 * `pending` is the promise of the transition in flight, or undefined when none
 * is running; an entity reads it to answer a question about its own state, such
 * as whether a close must wait for an in-flight connect. `execute` starts the
 * work when nothing is in flight, and joins the running transition otherwise.
 */
export interface BrowserTransitionInterface<T> {
	readonly pending: Promise<T> | undefined
	/**
	 * Starts the work when nothing is in flight, and otherwise joins the running transition
	 * and returns its result.
	 */
	execute(work: BrowserTransitionFunction<T>): Promise<T>
}

// === Browser writer

/**
 * Provides a pluggable sink for persisting captured browser bytes to a path.
 *
 * @remarks
 * Core never touches a filesystem directly — a page accepts an optional
 * writer (server supplies an `fs`-backed implementation) and calls it when a
 * screenshot, PDF, trace, or HAR request carries a `path`.
 */
export interface BrowserWriterInterface {
	/** Persists the captured bytes to the given path, creating its parent directories. */
	write(path: string, data: Uint8Array): Promise<void>
}

// === Browser shared

/** Describes the viewport dimensions for a browser page. */
export interface BrowserViewport {
	readonly width: number
	readonly height: number
	readonly scale?: number
	readonly mobile?: boolean
	readonly touch?: boolean
	readonly landscape?: boolean
}

/** Names the page load condition for navigation — the CDP load event awaited by `navigate()`. */
export type BrowserNavigationCondition = 'commit' | 'load' | 'domcontentloaded' | 'idle'

/**
 * Describes the options for creating a page through its context.
 *
 * @remarks
 * - `on` — initial event listeners wired at construction
 * - `error` — observer error handler forwarded to the emitter
 * - `url` — navigate to this URL immediately after creation
 * - `viewport` — override the context-level default viewport
 * - `timeout` — navigation timeout for the initial URL
 */
export interface BrowserPageOptions {
	readonly on?: EmitterHooks<BrowserPageEventMap>
	readonly error?: EmitterErrorHandler
	readonly url?: string
	readonly viewport?: BrowserViewport
	readonly timeout?: number
}

/**
 * Describes the options for page navigation.
 *
 * @remarks
 * - `condition` — page load condition to wait for (default `'load'`)
 * - `timeout` — bounds the whole navigate call (the `Page.navigate` send
 *   itself plus the load-event wait), in milliseconds
 * - `signal` — aborts the `Page.navigate` send
 */
export interface BrowserNavigationOptions extends BrowserCallOptions {
	readonly condition?: BrowserNavigationCondition
}

/** Describes the outcome of a top-level navigation command. */
export interface BrowserNavigationResult {
	readonly url: string
	readonly response: BrowserResponse | undefined
	readonly same: boolean
}

/** Provides URL and network-idle waits associated with one page. */
export interface BrowserNavigationManagerInterface {
	/**
	 * Resolves with the URL of the next navigation, same-document ones included, matching the `*`
	 * and `**` glob pattern. Rejects on timeout, and with `signal.reason` on abort.
	 */
	wait(pattern: string, options?: BrowserCallOptions): Promise<string>
	/**
	 * Resolves on the next `networkIdle` lifecycle event of the page's current loader. Rejects on
	 * timeout, and with `signal.reason` on abort.
	 */
	idle(options?: BrowserCallOptions): Promise<void>
	/**
	 * Opens a record of the navigations the page's frames start from this call on, for an input
	 * dispatched into `frame` next. Thrown when the page is closed: the page's closed error.
	 */
	record(frame: string): BrowserNavigationRecordInterface
}

/**
 * Settles the navigation an input into one frame started, from the steps the page accepted after
 * the record opened.
 *
 * @remarks
 * The record's eligible frames are its frame, every ancestor the page can name, and the main
 * frame, plus each frame a `settle` destination resolves to. The earliest eligible start is
 * selected; a later start in that frame before its commit supersedes it; the commit carries the
 * selected loader when both are known, else it is the frame's first commit after the start; the
 * load carries the commit's loader; and a same-document commit completes the navigation.
 */
export interface BrowserNavigationRecordInterface {
	/**
	 * Resolves when the record's frame or one of its ancestors starts a navigation after the record
	 * opened; `settle` reports that navigation's reason. Rejects at `timeout` with
	 * `TIMEOUT`, with `signal.reason` on abort, and when the record ends or the
	 * page closes.
	 */
	wait(options?: BrowserCallOptions): Promise<void>
	/**
	 * Follows the earliest navigation started after the record opened in the record's frame, one of
	 * its ancestors, or a frame `destinations` names, waiting within `timeout` for a destination to
	 * start one. Resolves with the stage reached at completion or at `timeout` and the reason
	 * `Page.frameRequestedNavigation` named for the navigation, or `undefined` when none started; a
	 * selected frame that detaches ends the wait with the stage it reached. Rejects with
	 * `signal.reason` on abort, and when the record ends or the page closes.
	 */
	settle(options?: BrowserSettlementOptions): Promise<BrowserSettlementResult | undefined>
	/** Ends the record and rejects a pending `wait` or `settle`. */
	destroy(): void
}

/**
 * Configures the navigation manager a page constructs over itself.
 *
 * @remarks
 * - `client` — the CDP client the page drives
 * - `session` — the page's own CDP session id
 * - `loader` — reads the loader id of the page's current main document
 * - `steps` — the navigation steps the page accepts from the session that owns each frame
 * - `parent` — reads the parent frame id the page knows for a frame
 */
export interface BrowserNavigationManagerOptions {
	readonly client: CDPClientInterface
	readonly session: string
	readonly loader: () => string | undefined
	readonly steps: EmitterInterface<BrowserNavigationEventMap>
	readonly parent: (frame: string) => string | undefined
}

/**
 * Configures one navigation record over a page's navigation steps.
 *
 * @remarks
 * - `main` — the page's main frame id
 * - `parent` — reads the parent frame id the page knows for a frame
 * - `frame` — the frame the recorded input is dispatched into
 * - `signal` — ends the record when the page's lifetime ends
 */
export interface BrowserNavigationRecordOptions {
	readonly main: string
	readonly parent: (frame: string) => string | undefined
	readonly frame: string
	readonly signal: AbortSignal
}

/** Opens the records that settle the popups an input into a page opens. */
export interface BrowserPopupManagerInterface {
	/**
	 * Opens a record of the popups the page opens from this call on, for an input dispatched next.
	 * Thrown when the page is closed: the page's closed error.
	 */
	record(): BrowserPopupRecordInterface
}

/**
 * Settles the popups an input opened, from the `Page.windowOpen` reports the page's own session
 * sends after the record opened.
 *
 * @remarks
 * Chromium 141 reports `Page.windowOpen` on the opener's session before it answers the input that
 * opened the window, and reports none for a `window.open` that names a window already open. Each
 * report names one popup: the record counts the reports, and a popup target the page begins to
 * adopt after the record opened concludes either announced, when the page emits it through
 * `popup`, or skipped, when it closes or fails its setup first. The record selects by arrival, not
 * by cause, so a popup another script opens while the record is open counts too. Chromium 141
 * reports such a popup only to target discovery, so a page constructed without a `reference`
 * function, which takes no part in discovery, counts no report.
 */
export interface BrowserPopupRecordInterface {
	/**
	 * Resolves at once with an empty list when no report arrived after the record opened; otherwise
	 * waits within `timeout` until as many adopted popups concluded as reports arrived, and resolves
	 * with the announced popups whose `opener` is this page, in announcement order, at that point or
	 * at `timeout`. Rejects with `signal.reason` on abort, and when the record ends or the page
	 * closes.
	 */
	settle(options?: BrowserCallOptions): Promise<readonly BrowserPageInterface[]>
	/** Ends the record and rejects a pending `settle`. */
	destroy(): void
}

/**
 * Names the frame a submission targets relative to the frame whose document submitted, mirroring
 * the HTML `_self`, `_parent`, and `_top` keywords.
 */
export type BrowserDestinationRelationship = 'self' | 'parent' | 'top'

/**
 * Pairs a document that recorded a surviving submission with the submission's destination.
 *
 * @remarks
 * - `frame` — the id of the frame whose document submitted
 * - `relationship` — the destination relative to that frame
 */
export interface BrowserDestination {
	readonly frame: string
	readonly relationship: BrowserDestinationRelationship
}

/**
 * Configures a record's settlement.
 *
 * @remarks
 * - `destinations` — the submissions whose destination frames become eligible; a destination
 *   whose parent the page cannot name makes the first start in any frame eligible
 * - `timeout` — bounds the settlement, which then resolves with the stage it reached
 */
export interface BrowserSettlementOptions extends BrowserCallOptions {
	readonly destinations?: readonly BrowserDestination[]
}

/** Names how far a settled navigation got: requested, committed, or loaded. */
export type BrowserNavigationStage = 'requested' | 'committed' | 'loaded'

/**
 * Names why a frame requested a navigation, mirroring the CDP `Page.ClientNavigationReason` values
 * that `Page.frameRequestedNavigation` carries as of Chromium 141.
 */
export type BrowserNavigationReason =
	| 'anchorClick'
	| 'formSubmissionGet'
	| 'formSubmissionPost'
	| 'httpHeaderRefresh'
	| 'initialFrameNavigation'
	| 'metaTagRefresh'
	| 'other'
	| 'pageBlockInterstitial'
	| 'reload'
	| 'scriptInitiated'

/** Carries one recorded navigation event and its frame identity. */
export type BrowserNavigationStep =
	| {
			readonly event: 'request'
			readonly frame: string
			readonly url: string
			readonly loader: string | undefined
			readonly reason: BrowserNavigationReason | undefined
	  }
	| {
			readonly event: 'commit'
			readonly frame: string
			readonly url: string
			readonly loader: string | undefined
			readonly same: boolean
	  }
	| { readonly event: 'load'; readonly frame: string; readonly loader: string | undefined }
	| { readonly event: 'detach'; readonly frame: string; readonly swapped: boolean }

/** Carries the settlement selected after a navigation event. */
export interface BrowserNavigationSelection {
	readonly done: boolean
	readonly result: BrowserSettlementResult | undefined
}

/**
 * Configures a scan over recorded navigation steps.
 *
 * @remarks
 * - `frames` — the frames whose request may start the selected navigation
 * - `any` — if `true`, a request from any frame may start it; if `false`, only `frames`.
 *   Default: `false`
 */
export interface BrowserNavigationScanOptions {
	readonly frames: ReadonlySet<string>
	readonly any?: boolean
}

/** Yields the settlement selected after each recorded navigation step. */
export interface BrowserNavigationScanInterface extends IteratorObject<
	BrowserNavigationSelection,
	undefined
> {
	/** Yields the settlement selected after the next navigation step. */
	next(): IteratorResult<BrowserNavigationSelection, undefined>
}

/**
 * Describes the navigation a record settled.
 *
 * @remarks
 * - `url` — the requested URL for `requested`, and the committed URL otherwise
 * - `stage` — how far the navigation got
 * - `reason` — why the frame requested the navigation, from `Page.frameRequestedNavigation`;
 *   undefined for a navigation the protocol announced with no reason, such as one the browser
 *   started
 */
export interface BrowserSettlementResult {
	readonly url: string
	readonly stage: BrowserNavigationStage
	readonly reason: BrowserNavigationReason | undefined
}

/**
 * Maps the navigation steps a page accepts from the session that owns each frame, which it hands to
 * its navigation and element managers.
 *
 * @remarks
 * - `request` — a frame started a navigation, with its loader when the protocol names one and its
 *   reason when the latest current-tab `Page.frameRequestedNavigation` for the frame since its
 *   previous start, from any session the page knows, named the same URL and a known reason and the
 *   start repeats no history entry
 * - `commit` — a frame committed a document, or a same-document navigation when `same` is `true`
 * - `load` — a frame's document loaded, with the loader of its commit
 * - `detach` — a frame left its document; `swapped` is `true` when the frame persists in another
 *   renderer
 */
export type BrowserNavigationEventMap = {
	readonly request: readonly [
		frame: string,
		url: string,
		loader: string | undefined,
		reason: BrowserNavigationReason | undefined,
	]
	readonly commit: readonly [frame: string, url: string, loader: string | undefined, same: boolean]
	readonly load: readonly [frame: string, loader: string | undefined]
	readonly detach: readonly [frame: string, swapped: boolean]
}

/**
 * Describes the options shared by every trusted input operation.
 *
 * @remarks
 * - `delay` — milliseconds between the transitions the operation dispatches
 */
export interface BrowserInputOptions {
	readonly delay?: number
}

/**
 * Describes the options for a trusted mouse click.
 *
 * @remarks
 * - `button` — pressed mouse button (default `'left'`)
 * - `count` — click count reported to the page (default `1`)
 */
export interface BrowserClickOptions extends BrowserInputOptions {
	readonly button?: BrowserMouseButton
	readonly count?: number
}

/**
 * Describes the options for a trusted mouse drag.
 *
 * @remarks
 * - `button` — pressed mouse button (default `'left'`)
 * - `steps` — interpolated move events between start and end (default `10`)
 */
export interface BrowserDragOptions extends BrowserInputOptions {
	readonly button?: BrowserMouseButton
	readonly steps?: number
}

/**
 * Describes the options for taking a page screenshot.
 *
 * @remarks
 * - `path` — file path to persist the screenshot to, through the page's writer
 * - `full` — capture the full scrollable page (default `false`)
 * - `format` — image format (default `'png'`)
 * - `quality` — JPEG quality 0–100 (ignored for PNG)
 * - `mask` — elements whose current boxes the capture covers with `color`; a gone element rejects the capture
 */
export interface BrowserScreenshotOptions {
	readonly path?: string
	readonly full?: boolean
	readonly format?: 'png' | 'jpeg'
	readonly quality?: number
	readonly clip?: BrowserRect
	readonly transparent?: boolean
	readonly animations?: boolean
	readonly caret?: boolean
	readonly scale?: BrowserScreenshotScale
	readonly mask?: readonly BrowserPageElementInterface[]
	readonly color?: string
}

/**
 * Describes the result of a page screenshot.
 *
 * @remarks
 * - `bytes` — raw image bytes
 * - `path` — file path if persisted through the page's writer, otherwise undefined
 */
export interface BrowserScreenshotResult {
	readonly bytes: Uint8Array
	readonly path: string | undefined
}

/** Runs one teardown step to settlement while the first failure is retained. */
export type BrowserTeardownFunction = () => Promise<unknown>

// === Browser handles

/**
 * Represents a remote JavaScript object retained in one frame execution context.
 */
export interface BrowserHandleInterface {
	readonly id: string
	/** Reads the object back by value. */
	value(options?: BrowserCallOptions): Promise<unknown>
	/** Runs a function declaration with the handle as `this`, by value. */
	call(
		declaration: string,
		args?: readonly unknown[],
		options?: BrowserCallOptions,
	): Promise<unknown>
	/**
	 * Retains one own property as its own handle, or returns `undefined` when the property is
	 * absent.
	 */
	property(name: string, options?: BrowserCallOptions): Promise<BrowserHandleInterface | undefined>
	/** Reads every own property by value. */
	properties(options?: BrowserCallOptions): Promise<Readonly<Record<string, unknown>>>
	/** Releases the retained remote object. Idempotent. */
	destroy(): Promise<void>
}

/**
 * Configures a handle over one retained remote object.
 *
 * @remarks
 * - `session` — the CDP session that owns the object
 * - `id` — the remote object id
 */
export interface BrowserHandleOptions {
	readonly session: string
	readonly id: string
}

/** Runs a host function exposed into page JavaScript. */
export type BrowserBindingHandler = (...args: unknown[]) => unknown | Promise<unknown>

/** Describes a decoded page-to-host binding call. */
export interface BrowserBindingCall {
	readonly id: string
	readonly name: string
	readonly args: readonly unknown[]
	readonly context: number
}

/** Manages initialization scripts and host bindings for one page. */
export interface BrowserScriptManagerInterface {
	/** Installs a script evaluated on every new document, and returns its identifier. */
	add(source: string): Promise<string>
	/** Removes one installed script by identifier. */
	remove(id: string): Promise<void>
	/** Binds a host function to a page-global name, callable from page JavaScript. */
	expose(name: string, handler: BrowserBindingHandler): Promise<void>
	/** Removes one exposed binding and its installed bridge script. */
	revoke(name: string): Promise<void>
	/** Removes every installed script and binding this manager owns. */
	destroy(): Promise<void>
}

// === Browser accessibility

/** Represents one decoded Chromium accessibility node. */
export interface BrowserAXNode {
	readonly id: string
	readonly parent: string | undefined
	readonly children: readonly string[]
	readonly backend: number | undefined
	readonly frame: string | undefined
	readonly ignored: boolean
	readonly role: string | undefined
	readonly name: string | undefined
	readonly description: string | undefined
	readonly value: unknown
	readonly properties: Readonly<Record<string, unknown>>
}

/** Describes a serializable accessibility-tree snapshot. */
export interface BrowserAccessibilitySnapshot {
	readonly roots: readonly string[]
	readonly nodes: readonly BrowserAXNode[]
}

/** Describes the options for an accessibility snapshot. */
export interface BrowserAccessibilityOptions {
	readonly root?: number
	readonly depth?: number
}

/** Inspects the accessibility tree. */
export interface BrowserAccessibilityInterface {
	/** Reads the full accessibility tree, optionally pruned to the interesting nodes. */
	snapshot(options?: BrowserAccessibilityOptions): Promise<BrowserAccessibilitySnapshot>
}

// === Browser diagnostics

/** Describes the options for a Chromium trace capture. */
export interface BrowserTraceOptions {
	readonly path?: string
	readonly categories?: readonly string[]
	readonly screenshots?: boolean
	readonly samples?: boolean
}

/** Describes the result of a trace capture. */
export interface BrowserTraceResult {
	readonly bytes: Uint8Array
	readonly path: string | undefined
}

/** Represents one decoded IO stream read. */
export interface BrowserStreamChunk {
	readonly bytes: Uint8Array
	readonly eof: boolean
}

/** Drives the trace capture lifecycle. */
export interface BrowserTraceInterface {
	readonly active: boolean
	/**
	 * Begins tracing with the given categories. Throws a `BrowserError` when a trace is
	 * already active.
	 */
	start(options?: BrowserTraceOptions): Promise<void>
	/**
	 * Ends tracing, drains the IO stream, and writes it through the page writer when a path
	 * was set.
	 */
	stop(): Promise<BrowserTraceResult>
	/**
	 * Stops an active trace, discarding any failure, and does nothing when no trace is
	 * running.
	 */
	destroy(): Promise<void>
}

/**
 * Configures one trace capture: the trace settings and the writer a `path` requires.
 *
 * @remarks
 * - `writer` — persists the trace bytes when `path` is set
 */
export interface BrowserTraceCaptureOptions extends BrowserTraceOptions {
	readonly writer?: BrowserWriterInterface
}

/** Owns initialization, stream completion, and cleanup for one trace. */
export interface BrowserTraceCaptureInterface {
	/** Reports whether the capture started and has not stopped. */
	readonly active: boolean
	/** Reports whether the capture failed to start or was stopped. */
	readonly closed: boolean
	/** Resolves when the capture released its protocol subscription. */
	readonly ended: Promise<void>
	/** Subscribes to trace completion and starts tracing. */
	start(): Promise<void>
	/** Ends tracing, drains the IO stream, and writes it through the writer when a path was set. */
	stop(): Promise<BrowserTraceResult>
}

/** Describes a source range reported by JavaScript or CSS coverage. */
export interface BrowserCoverageRange {
	readonly start: number
	readonly end: number
	readonly count: number
}

/** Describes function coverage inside one script. */
export interface BrowserFunctionCoverage {
	readonly name: string
	readonly ranges: readonly BrowserCoverageRange[]
	readonly block: boolean
}

/** Describes JavaScript script coverage. */
export interface BrowserScriptCoverage {
	readonly id: string
	readonly url: string
	readonly functions: readonly BrowserFunctionCoverage[]
}

/** Describes CSS stylesheet coverage. */
export interface BrowserStyleCoverage {
	readonly id: string
	readonly ranges: readonly BrowserCoverageRange[]
}

/** Describes the options for a coverage capture. */
export interface BrowserCoverageOptions {
	readonly javascript?: boolean
	readonly css?: boolean
	readonly detailed?: boolean
}

/** Describes combined JavaScript and CSS usage. */
export interface BrowserCoverageResult {
	readonly scripts: readonly BrowserScriptCoverage[]
	readonly styles: readonly BrowserStyleCoverage[]
}

/** Drives the coverage capture lifecycle. */
export interface BrowserCoverageInterface {
	readonly active: boolean
	/**
	 * Arms the requested domains. Throws a `BrowserError` when collection is already active or
	 * when neither domain is requested.
	 */
	start(options?: BrowserCoverageOptions): Promise<void>
	/** Reads the collected usage and disarms every domain it armed. */
	stop(): Promise<BrowserCoverageResult>
	/**
	 * Stops an active collector, discarding any failure, and does nothing when no collection
	 * is running.
	 */
	destroy(): Promise<void>
}

/** Represents one Performance-domain metric. */
export interface BrowserMetric {
	readonly name: string
	readonly value: number
}

/** Describes a JavaScript call frame from a CPU profile. */
export interface BrowserProfileFrame {
	readonly function: string
	readonly script: string
	readonly url: string
	readonly line: number
	readonly column: number
}

/** Represents one node in a sampled CPU profile. */
export interface BrowserProfileNode {
	readonly id: number
	readonly frame: BrowserProfileFrame
	readonly hit: number | undefined
	readonly children: readonly number[]
}

/** Describes a sampled CPU profile. */
export interface BrowserProfile {
	readonly start: number
	readonly end: number
	readonly nodes: readonly BrowserProfileNode[]
	readonly samples: readonly number[]
	readonly deltas: readonly number[]
}

/**
 * Reads Performance-domain metrics.
 *
 * @remarks
 * Each call enables the Performance domain and disables it again, so the
 * reader holds no protocol state and needs no teardown. Sampled CPU profiling
 * is {@link BrowserProfilerInterface}, its peer under `diagnostics`.
 */
export interface BrowserPerformanceInterface {
	/** Enables the domain, reads every metric, and disables the domain again. */
	metrics(): Promise<readonly BrowserMetric[]>
}

/** Drives the sampled CPU profile lifecycle. */
export interface BrowserProfilerInterface {
	readonly active: boolean
	/**
	 * Begins sampling, optionally at an explicit positive integer interval in microseconds.
	 */
	start(interval?: number): Promise<void>
	/** Ends sampling and decodes the profile's nodes, samples, and time deltas. */
	stop(): Promise<BrowserProfile>
	/**
	 * Stops an active profiler, discarding any failure, and does nothing when no profile is
	 * running.
	 */
	destroy(): Promise<void>
}

/** Groups the diagnostics by capability. */
export interface BrowserDiagnosticsInterface {
	readonly trace: BrowserTraceInterface
	readonly coverage: BrowserCoverageInterface
	readonly performance: BrowserPerformanceInterface
	readonly profiler: BrowserProfilerInterface
	/** Tears down every diagnostics capability this page's group owns. */
	destroy(): Promise<void>
}

/**
 * Configures the diagnostics group of a frame and the trace inside it.
 *
 * @remarks
 * Shared by BrowserDiagnostics and BrowserTrace.
 * - `writer` — persists the captures a `path` names
 */
export interface BrowserDiagnosticsOptions {
	readonly writer?: BrowserWriterInterface
}

// === Browser clock

/** Controls Chromium virtual time for deterministic page timers. */
export interface BrowserClockInterface {
	readonly active: boolean
	/** Takes over the page clock, optionally seeding it with an epoch time. */
	start(time?: number): Promise<void>
	/** Suspends virtual time so no page timer advances. */
	pause(): Promise<void>
	/** Continues virtual time after a pause. */
	resume(): Promise<void>
	/**
	 * Moves virtual time forward by the given milliseconds, firing the timers that fall due.
	 */
	advance(ms: number): Promise<void>
	/** Returns the page to the real clock, and does nothing when no clock was active. */
	stop(): Promise<void>
}

// === Browser input

/** Describes a point in viewport CSS pixels. */
export interface BrowserPoint {
	readonly x: number
	readonly y: number
}

/** Names a mouse button understood by Chromium's Input domain. */
export type BrowserMouseButton = 'left' | 'middle' | 'right' | 'back' | 'forward'

/** Names a screenshot coordinate scale. */
export type BrowserScreenshotScale = 'css' | 'device'

/** Describes normalized CDP keyboard key data. */
export interface BrowserKey {
	readonly key: string
	readonly code: string
	readonly text: string | undefined
	readonly number: number
}

/** Describes a parsed keyboard chord. */
export interface BrowserChord {
	readonly modifiers: readonly string[]
	readonly key: string
}

/**
 * Collects every option a trusted-input operation can carry.
 *
 * @remarks
 * The intersection of each option type that carries a bounded key, so one
 * validator answers for a mouse click, a mouse drag, and keyboard entry alike.
 */
export type BrowserOperationOptions = BrowserClickOptions & BrowserDragOptions

/** Provides keyboard input operations bound to one frame target session. */
export interface BrowserKeyboardInterface {
	/**
	 * Presses one key and holds it, retaining it in the modifier mask when it is a modifier.
	 */
	down(key: string): Promise<void>
	/**
	 * Releases one key, dropping it from the modifier mask even when the release frame fails.
	 */
	up(key: string): Promise<void>
	/**
	 * Presses a chord: holds its modifiers, presses and releases its terminal key, then
	 * releases the modifiers.
	 */
	press(key: string, options?: BrowserInputOptions): Promise<void>
	/** Types a string as one press and release per character. */
	type(value: string, options?: BrowserInputOptions): Promise<void>
	/** Inserts composed text in one frame, firing no per-key events. */
	insert(value: string): Promise<void>
}

/** Provides mouse input operations bound to one frame target session. */
export interface BrowserMouseInterface {
	/** Moves the pointer to a point, carrying the pressed buttons. */
	move(point: BrowserPoint): Promise<void>
	/** Presses a button at the current point, adding it to the pressed mask. */
	down(button?: BrowserMouseButton, count?: number): Promise<void>
	/**
	 * Releases a button at the current point, dropping it from the mask even when the frame
	 * fails.
	 */
	up(button?: BrowserMouseButton, count?: number): Promise<void>
	/** Moves to the given point, presses, optionally delays, and releases. */
	click(point: BrowserPoint, options?: BrowserClickOptions): Promise<void>
	/** Presses at the start, moves in the requested steps to the end, and releases. */
	drag(start: BrowserPoint, end: BrowserPoint, options?: BrowserDragOptions): Promise<void>
	/** Sends a wheel delta at the current point. */
	wheel(delta: BrowserPoint): Promise<void>
}

/** Provides touch input operations bound to one frame target session. */
export interface BrowserTouchInterface {
	/**
	 * Dispatches a touch start at the point and a touch end, cancelling the touch on failure.
	 */
	tap(point: BrowserPoint): Promise<void>
}

/** Describes the actionability checks performed before element input. */
export interface BrowserActionabilityOptions {
	readonly visible?: boolean
	readonly stable?: boolean
	readonly events?: boolean
	readonly enabled?: boolean
	readonly editable?: boolean
	readonly position?: BrowserPoint
}

/** Describes a decoded content quad and its actionable center. */
export interface BrowserQuad {
	readonly points: readonly [number, number, number, number, number, number, number, number]
	readonly center: BrowserPoint
}

// === Browser PDF

/** Describes the paper margin lengths accepted by Chromium print-to-PDF. */
export interface BrowserMargin {
	readonly top?: number
	readonly right?: number
	readonly bottom?: number
	readonly left?: number
}

/** Describes the options for printing a Chromium page to PDF. */
export interface BrowserPDFOptions {
	readonly path?: string
	readonly landscape?: boolean
	readonly background?: boolean
	readonly scale?: number
	readonly width?: number
	readonly height?: number
	readonly margin?: BrowserMargin
	readonly ranges?: string
	readonly header?: string
	readonly footer?: string
	readonly tagged?: boolean
	readonly outline?: boolean
}

/** Describes the result of printing a page to PDF. */
export interface BrowserPDFResult {
	readonly bytes: Uint8Array
	readonly path: string | undefined
}

// === Browser page events

/** Names a JavaScript dialog category reported by Chromium. */
export type BrowserDialogCategory = 'alert' | 'confirm' | 'prompt' | 'beforeunload'

/** Represents one active JavaScript dialog. */
export interface BrowserDialogInterface {
	readonly category: BrowserDialogCategory
	readonly message: string
	readonly default: string
	/**
	 * Accepts the dialog, optionally supplying prompt text. Throws when the dialog is already
	 * handled.
	 */
	accept(value?: string): Promise<void>
	/** Dismisses the dialog. Throws when the dialog is already handled. */
	dismiss(): Promise<void>
}

/**
 * Configures one dialog from its `Page.javascriptDialogOpening` report.
 *
 * @remarks
 * - `category` — the dialog's category
 * - `message` — the dialog's message
 * - `default` — the prompt's default text, mirroring the CDP `defaultPrompt` field
 */
export interface BrowserDialogOptions {
	readonly category: BrowserDialogCategory
	readonly message: string
	readonly default: string
}

/** Represents one intercepted file chooser. */
export interface BrowserFileChooserInterface {
	readonly multiple: boolean
	/**
	 * Sets the chosen files. Throws when a single-file chooser is given several, and when the
	 * chooser is already handled.
	 */
	upload(files: readonly string[]): Promise<void>
	/** Dismisses the chooser with an empty selection. Throws when the chooser is already handled. */
	dismiss(): Promise<void>
}

/**
 * Configures one file chooser from its `Page.fileChooserOpened` report.
 *
 * @remarks
 * - `backend` — the backend node id of the file input, mirroring the CDP `backendNodeId` field
 * - `multiple` — if `true`, the chooser accepts several files; if `false`, one. Default: `false`
 */
export interface BrowserFileChooserOptions {
	readonly backend: number
	readonly multiple?: boolean
}

/** Names a download lifecycle phase. */
export type BrowserDownloadStatus = 'pending' | 'complete' | 'aborted'

/** Maps the download progress events. */
export type BrowserDownloadEventMap = {
	readonly progress: readonly [received: number, total: number]
	readonly complete: readonly [path: string | undefined]
	readonly abort: readonly []
}

/** Describes a protocol-neutral download progress update. */
export interface BrowserDownloadProgress {
	readonly status: BrowserDownloadStatus
	readonly received: number
	readonly total: number
	readonly path?: string
}

/** Describes a decoded `Browser.downloadWillBegin` event. */
export interface BrowserDownloadStart {
	readonly id: string
	readonly url: string
	readonly name: string
	readonly frame: string
}

/**
 * Represents one context download tracked through Chromium's Browser domain.
 *
 * @remarks
 * Progress arrives from the owning page, which drives the concrete
 * `BrowserDownload` through private callbacks; consumers observe progress and may abort.
 */
export interface BrowserDownloadInterface {
	readonly emitter: EmitterInterface<BrowserDownloadEventMap>
	readonly id: string
	readonly url: string
	readonly name: string
	readonly status: BrowserDownloadStatus
	readonly received: number
	readonly total: number
	readonly path: string | undefined
	/**
	 * Aborts the download by sending CDP `Browser.cancelDownload`, and is ignored unless the
	 * status is still pending. The status becomes `'aborted'` and the `abort` event fires.
	 */
	abort(): Promise<void>
}

/**
 * Supplies one download's identity and the callback that drives its progress.
 *
 * @remarks
 * - `id` — the download's GUID from `Browser.downloadWillBegin`
 * - `url` — the downloaded URL
 * - `name` — the suggested file name
 * - `context` — the remote browser context the download belongs to; omission addresses the
 *   default context
 * - `drive` — receives the update callback the owning page calls with each progress report
 */
export interface BrowserDownloadInput {
	readonly id: string
	readonly url: string
	readonly name: string
	readonly context?: string
	readonly drive?: (update: (progress: BrowserDownloadProgress) => void) => void
}

/** Represents one console API call. */
export interface BrowserConsoleMessage {
	readonly level: string
	readonly text: string
	readonly values: readonly unknown[]
	readonly timestamp: number
	readonly stack: readonly BrowserStackFrame[]
}

/** Represents one browser-side stack frame. */
export interface BrowserStackFrame {
	readonly url: string
	readonly function: string
	readonly line: number
	readonly column: number
}

/** Represents one uncaught page exception. */
export interface BrowserPageError {
	readonly message: string
	readonly stack: readonly BrowserStackFrame[]
	readonly timestamp: number
}

/** Names a worker target category. */
export type BrowserWorkerCategory = 'worker' | 'service_worker' | 'shared_worker'

/** Represents a script worker attached to a page target. */
export interface BrowserWorkerInterface {
	readonly id: string
	readonly url: string
	readonly category: BrowserWorkerCategory
	/** Evaluates a guarded expression in the worker and returns its value. */
	evaluate(expression: string, options?: BrowserCallOptions): Promise<unknown>
	/** Issues one CDP method call on the worker's session. */
	send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		options?: BrowserCallOptions,
	): Promise<unknown>
	/** Stops driving the worker locally without closing its target. */
	destroy(): void
	/** Closes the worker target, tolerating a worker that already terminated. Idempotent. */
	close(): Promise<void>
}

/**
 * Configures one worker from its attached target.
 *
 * @remarks
 * - `session` — the worker's CDP session id
 * - `id` — the worker's target id
 * - `url` — the worker script's URL
 * - `category` — the worker's target category
 */
export interface BrowserWorkerOptions {
	readonly session: string
	readonly id: string
	readonly url: string
	readonly category: BrowserWorkerCategory
}

/** Maps the typed page, frame, target, and user-visible browser events. */
export type BrowserPageEventMap = {
	readonly navigate: readonly [url: string, same: boolean]
	readonly session: readonly [frame: BrowserFrameInterface]
	readonly attach: readonly [frame: BrowserFrameInterface]
	readonly detach: readonly [frame: string]
	readonly popup: readonly [page: BrowserPageInterface]
	readonly dialog: readonly [dialog: BrowserDialogInterface]
	readonly chooser: readonly [chooser: BrowserFileChooserInterface]
	readonly download: readonly [download: BrowserDownloadInterface]
	readonly console: readonly [message: BrowserConsoleMessage]
	readonly error: readonly [error: BrowserPageError]
	readonly crash: readonly []
	readonly worker: readonly [worker: BrowserWorkerInterface]
	readonly request: readonly [request: BrowserRequest]
	readonly response: readonly [response: BrowserResponse]
	readonly failure: readonly [failure: BrowserRequestFailure]
	readonly socket: readonly [socket: BrowserWebSocketInterface]
	readonly close: readonly []
}

// === Browser network

/** Represents one observed browser request. */
export interface BrowserRequest {
	readonly id: string
	readonly loader: string | undefined
	readonly frame: string | undefined
	readonly url: string
	readonly method: string
	readonly headers: Readonly<Record<string, string>>
	readonly post: string | undefined
	readonly resource: string | undefined
	readonly timestamp: number | undefined
	readonly walltime: number | undefined
	readonly redirect: BrowserResponse | undefined
}

/** Describes the TLS details supplied with a browser response. */
export interface BrowserSecurity {
	readonly protocol: string
	readonly issuer: string
	readonly from: number
	readonly to: number
}

/** Describes the start/end pair for one network timing phase. */
export interface BrowserPhaseSpan {
	readonly start: number
	readonly end: number
}

/** Holds network timing values in milliseconds relative to request time. */
export interface BrowserTimeline {
	readonly request: number
	readonly proxy: BrowserPhaseSpan | undefined
	readonly dns: BrowserPhaseSpan | undefined
	readonly connect: BrowserPhaseSpan | undefined
	readonly ssl: BrowserPhaseSpan | undefined
	readonly send: BrowserPhaseSpan | undefined
	readonly receive: number | undefined
}

/** Represents one observed browser response. */
export interface BrowserResponse {
	readonly id: string
	readonly loader: string
	readonly frame: string | undefined
	readonly url: string
	readonly status: number
	readonly phrase: string
	readonly headers: Readonly<Record<string, string>>
	readonly mime: string
	readonly protocol: string
	readonly address: string | undefined
	readonly port: number | undefined
	readonly cached: boolean
	readonly worker: boolean
	readonly timestamp: number
	readonly timeline: BrowserTimeline | undefined
	readonly security: BrowserSecurity | undefined
}

/** Represents one failed browser request. */
export interface BrowserRequestFailure {
	readonly id: string
	readonly error: string
	readonly cancelled: boolean
	readonly blocked: string | undefined
}

/** Describes a WebSocket frame payload. */
export interface BrowserWebSocketFrame {
	readonly opcode: number
	readonly data: string
	readonly masked: boolean
	readonly timestamp: number
}

/** Maps the WebSocket lifecycle events. */
export type BrowserWebSocketEventMap = {
	readonly receive: readonly [frame: BrowserWebSocketFrame]
	readonly transmit: readonly [frame: BrowserWebSocketFrame]
	readonly error: readonly [message: string]
	readonly close: readonly [timestamp: number]
}

/**
 * Represents one observed WebSocket connection.
 *
 * @remarks
 * The connection is an observation: a page's network manager reconstructs it
 * from network events through private callbacks; consumers observe its events.
 */
export interface BrowserWebSocketInterface {
	readonly emitter: EmitterInterface<BrowserWebSocketEventMap>
	readonly id: string
	readonly url: string
}

/**
 * Configures one observed WebSocket connection.
 *
 * @remarks
 * - `id` — the request id of the connection
 * - `url` — the connection's URL
 * - `drive` — receives the callbacks the owning network manager calls with each frame, failure,
 *   and close it observes
 */
export interface BrowserWebSocketOptions {
	readonly id: string
	readonly url: string
	readonly drive: (driver: {
		readonly receive: (frame: BrowserWebSocketFrame) => void
		readonly transmit: (frame: BrowserWebSocketFrame) => void
		readonly fail: (message: string) => void
		readonly close: (timestamp: number) => void
	}) => void
}

/** Maps the network events a page's network manager emits. */
export type BrowserNetworkEventMap = {
	readonly request: readonly [request: BrowserRequest]
	readonly response: readonly [response: BrowserResponse]
	readonly failure: readonly [failure: BrowserRequestFailure]
	readonly finish: readonly [id: string]
	readonly socket: readonly [socket: BrowserWebSocketInterface]
}

/** Describes route matching criteria. Omitted fields match all values. */
export interface BrowserRouteQuery {
	readonly url?: string
	readonly method?: string
	readonly resource?: string
}

/** Describes the overrides supplied when continuing an intercepted request. */
export interface BrowserRouteContinueOptions {
	readonly url?: string
	readonly method?: string
	readonly headers?: Readonly<Record<string, string>>
	readonly post?: string
}

/** Describes the synthetic response supplied when fulfilling an intercepted request. */
export interface BrowserRouteFulfillOptions {
	readonly status?: number
	readonly phrase?: string
	readonly headers?: Readonly<Record<string, string>>
	readonly body?: string | Uint8Array
}

/** Represents one paused Fetch-domain request. */
export interface BrowserRouteInterface {
	readonly id: string
	readonly request: BrowserRequest
	readonly handled: boolean
	/** Fails the request with a Chromium error reason, `'Failed'` by default. */
	abort(reason?: string): Promise<void>
	/**
	 * Lets the request proceed, optionally overriding its URL, method, headers, or post body.
	 */
	continue(options?: BrowserRouteContinueOptions): Promise<void>
	/**
	 * Answers the request locally. Throws when the status is not an integer from 100 to 999.
	 */
	fulfill(options: BrowserRouteFulfillOptions): Promise<void>
}

/** Runs for a matching intercepted request. */
export type BrowserRouteHandler = (route: BrowserRouteInterface) => void | Promise<void>

/** Represents one installed network route. */
export interface BrowserRouteDefinition {
	readonly query: BrowserRouteQuery
	readonly handler: BrowserRouteHandler
}

/**
 * Configures one paused request.
 *
 * @remarks
 * - `request` — the paused request; the route's `id` is the request's `id`
 */
export interface BrowserRouteOptions {
	readonly request: BrowserRequest
}

/**
 * Configures the route manager a network manager constructs over its route list.
 *
 * @remarks
 * - `start` — starts request interception before the first route is added
 * - `configure` — reapplies the interception patterns after the route list changes
 */
export interface BrowserRouteManagerOptions {
	readonly start: () => Promise<void>
	readonly configure: () => Promise<void>
}

/** Describes the options for a HAR recording. */
export interface BrowserHAROptions {
	readonly path?: string
	readonly content?: boolean
}

/** Represents one name/value pair in an HTTP archive. */
export interface BrowserHARValue {
	readonly name: string
	readonly value: string
}

/**
 * Represents one cookie in an HTTP archive.
 *
 * @remarks
 * HAR data preserves the official HAR 1.2 JSON field names. These compound
 * properties are external wire-schema keys, so archives remain interoperable
 * without a lossy projection layer.
 */
export interface BrowserHARCookie extends BrowserHARValue {
	readonly path?: string
	readonly domain?: string
	readonly expires?: string
	readonly httpOnly?: boolean
	readonly secure?: boolean
}

/** Describes request body metadata in an HTTP archive. */
export interface BrowserHARPost {
	readonly mimeType: string
	readonly text: string
}

/** Describes response body metadata in an HTTP archive. */
export interface BrowserHARContent {
	readonly size: number
	readonly mimeType: string
	readonly text?: string
	readonly encoding?: 'base64'
}

/** Describes a HAR 1.2 request entry. */
export interface BrowserHARRequest {
	readonly method: string
	readonly url: string
	readonly httpVersion: string
	readonly cookies: readonly BrowserHARCookie[]
	readonly headers: readonly BrowserHARValue[]
	readonly queryString: readonly BrowserHARValue[]
	readonly postData?: BrowserHARPost
	readonly headersSize: number
	readonly bodySize: number
}

/** Describes a HAR 1.2 response entry. */
export interface BrowserHARResponse {
	readonly status: number
	readonly statusText: string
	readonly httpVersion: string
	readonly cookies: readonly BrowserHARCookie[]
	readonly headers: readonly BrowserHARValue[]
	readonly content: BrowserHARContent
	readonly redirectURL: string
	readonly headersSize: number
	readonly bodySize: number
}

/** Holds HAR 1.2 phase timings in milliseconds. */
export interface BrowserHARTimings {
	readonly blocked: number
	readonly dns: number
	readonly connect: number
	readonly send: number
	readonly wait: number
	readonly receive: number
	readonly ssl: number
}

/** Represents one completed HTTP exchange in a HAR recording. */
export interface BrowserHAREntry {
	readonly startedDateTime: string
	readonly time: number
	readonly request: BrowserHARRequest
	readonly response: BrowserHARResponse
	readonly cache: Readonly<Record<string, unknown>>
	readonly timings: BrowserHARTimings
}

/** Describes the tool identity embedded in an HTTP archive. */
export interface BrowserHARCreator {
	readonly name: string
	readonly version: string
}

/** Describes the HAR 1.2 log object. */
export interface BrowserHARLog {
	readonly version: '1.2'
	readonly creator: BrowserHARCreator
	readonly entries: readonly BrowserHAREntry[]
}

/** Describes the standards-shaped HAR 1.2 document produced by the network manager. */
export interface BrowserHAR {
	readonly log: BrowserHARLog
}

/** Describes HAR replay behavior. */
export interface BrowserHARReplayOptions {
	readonly fallback?: boolean
}

/** Provides HAR recording and replay operations. */
export interface BrowserHARManagerInterface {
	readonly active: boolean
	/** Begins recording exchanges, optionally capturing response content. */
	start(options?: BrowserHAROptions): Promise<void>
	/** Ends recording and returns the archive, writing it when a path was given. */
	stop(): Promise<BrowserHAR>
	/** Serves matching requests from an archive instead of from the network. */
	replay(har: BrowserHAR, options?: BrowserHARReplayOptions): Promise<void>
	/** Drops the recorded entries and any active replay without ending the recording. */
	clear(): Promise<void>
}

/**
 * Configures the HAR manager a network manager constructs over itself.
 *
 * @remarks
 * - `writer` — persists the archive a recording's `path` names
 */
export interface BrowserHARManagerOptions {
	readonly writer?: BrowserWriterInterface
}

/** Configures the supplied network overrides without changing omitted keys. */
export interface BrowserNetworkOptions {
	readonly headers?: Readonly<Record<string, string>> | undefined
	readonly offline?: boolean | undefined
	/** Supplies credentials; undefined and omission retain the current credentials. */
	readonly credentials?: BrowserCredentials | undefined
}

/** Manages the request handlers installed on a page network. */
export interface BrowserRouteManagerInterface {
	/** Intercepts matching requests with this handler. */
	add(query: BrowserRouteQuery, handler: BrowserRouteHandler): Promise<void>
	/** Removes every route belonging to this handler. */
	remove(handler: BrowserRouteHandler): Promise<void>
	/** Removes every route. */
	clear(): Promise<void>
}

/** Provides page-scoped network observation and interception. */
export interface BrowserNetworkManagerInterface {
	/** Clears headers, offline mode, and credentials without removing routes. */
	clear(): Promise<void>
	readonly routes: BrowserRouteManagerInterface
	/** Applies the supplied network overrides; omitted keys retain their values. */
	apply(options: BrowserNetworkOptions): Promise<void>
	readonly emitter: EmitterInterface<BrowserNetworkEventMap>
	readonly har: BrowserHARManagerInterface
	/** Enables the Network domain and subscribes to its events. Idempotent. */
	start(): Promise<void>
	/** Reads one observed response body as bytes. */
	body(id: string): Promise<Uint8Array>
	/** Reads one observed response body as text. */
	text(id: string): Promise<string>
	/** Reads one observed response body as parsed JSON. */
	json(id: string): Promise<unknown>
	/** Removes every route, unsubscribes, and disables the domains this manager enabled. */
	destroy(): Promise<void>
}

/**
 * Configures the network manager of a frame.
 *
 * @remarks
 * - `writer` — persists the HAR archives the manager's `har` records to a path
 */
export interface BrowserNetworkManagerOptions {
	readonly writer?: BrowserWriterInterface
}

// === Browser context state

/** Names a cookie same-site policy understood by Chromium. */
export type BrowserSameSite = 'Strict' | 'Lax' | 'None'

/** Describes a cookie partition key used by CHIPS-partitioned cookies. */
export interface BrowserCookiePartition {
	readonly site: string
	readonly ancestor?: boolean
}

/** Represents one cookie returned from a browser context. */
export interface BrowserCookie {
	readonly name: string
	readonly value: string
	readonly domain: string
	readonly path: string
	readonly expires: number
	readonly http: boolean
	readonly secure: boolean
	readonly site: BrowserSameSite | undefined
	readonly partition: BrowserCookiePartition | undefined
}

/** Describes the input used to create or replace a browser cookie. */
export interface BrowserCookieInput {
	readonly name: string
	readonly value: string
	readonly url?: string
	readonly domain?: string
	readonly path?: string
	readonly expires?: number
	readonly http?: boolean
	readonly secure?: boolean
	readonly site?: BrowserSameSite
	readonly priority?: 'Low' | 'Medium' | 'High'
	readonly partition?: BrowserCookiePartition
}

/** Describes narrowing criteria for removing context cookies. */
export interface BrowserCookieFilter {
	readonly name?: string
	readonly domain?: string
	readonly path?: string
}

/** Provides cookie operations scoped to one browser context. */
export interface BrowserCookieManagerInterface {
	/** Reads the context cookies, optionally narrowed to the given URLs. */
	cookies(urls?: readonly string[]): Promise<readonly BrowserCookie[]>
	/** Writes the given cookies into the context. */
	set(cookies: readonly BrowserCookieInput[]): Promise<void>
	/** Removes the context cookies matching the filter; an empty filter is refused with `ARGUMENT`. */
	remove(filter: BrowserCookieFilter): Promise<void>
	/** Removes every cookie from the context. */
	clear(): Promise<void>
}

/**
 * Configures the cookie manager of one browser context.
 *
 * @remarks
 * - `context` — the remote browser context id; omission addresses the default context
 */
export interface BrowserCookieManagerOptions {
	readonly context?: string
}

/** Provides permission override operations scoped to one browser context. */
export interface BrowserPermissionManagerInterface {
	/** Grants each named permission, optionally for one origin, as its own CDP frame. */
	grant(permissions: readonly string[], origin?: string): Promise<void>
	/** Denies each named permission, optionally for one origin, as its own CDP frame. */
	deny(permissions: readonly string[], origin?: string): Promise<void>
	/** Removes every permission override on the context. */
	clear(): Promise<void>
}

/**
 * Configures the permission manager of one browser context.
 *
 * @remarks
 * - `context` — the remote browser context id; omission addresses the default context
 */
export interface BrowserPermissionManagerOptions {
	readonly context?: string
}

/** Represents one key/value pair from web storage. */
export interface BrowserStorageEntry {
	readonly name: string
	readonly value: string
}

/** Describes an origin-scoped local and session storage snapshot. */
export interface BrowserStorageOrigin {
	readonly origin: string
	readonly local: readonly BrowserStorageEntry[]
	readonly session: readonly BrowserStorageEntry[]
}

/** Describes a portable browser authentication and storage snapshot. */
export interface BrowserStorageState {
	readonly cookies: readonly BrowserCookieInput[]
	readonly origins: readonly BrowserStorageOrigin[]
}

/** Describes the options for collecting storage state from selected origins. */
export interface BrowserStorageOptions {
	readonly origins?: readonly string[]
}

/** Provides storage-state import, export, and clearing operations. */
export interface BrowserStorageManagerInterface {
	/** Reads the context cookies and the per-origin local and session storage. */
	snapshot(options?: BrowserStorageOptions): Promise<BrowserStorageState>
	/** Writes a previously read state back into the context. */
	restore(state: BrowserStorageState): Promise<void>
	/** Drops the storage of one origin, or of every origin when given none. */
	clear(origin?: string): Promise<void>
}

/**
 * Configures the storage manager a context constructs over its cookie manager.
 *
 * @remarks
 * - `pages` — reads the context's live pages, whose origins the manager reads and writes
 */
export interface BrowserStorageManagerOptions {
	readonly pages: BrowserPagesFunction
}

/** Describes the HTTP basic-auth credentials applied to context pages. */
export interface BrowserCredentials {
	readonly username: string
	readonly password: string
}

/** Describes a geographic location override. */
export interface BrowserGeolocation {
	readonly latitude: number
	readonly longitude: number
	readonly accuracy?: number
}

/**
 * Describes browser color and media feature overrides.
 *
 * @remarks
 * - `output` — emulated output medium, mirroring the CSS `media` type
 * - `scheme` — emulated `prefers-color-scheme` value
 * - `contrast` — emulated `prefers-contrast` value
 * - `motion` — emulated `prefers-reduced-motion` value
 * - `colors` — emulated `forced-colors` value, keeping the CSS feature's word
 */
export interface BrowserMedia {
	readonly output?: 'screen' | 'print'
	readonly scheme?: 'light' | 'dark' | 'no-preference'
	readonly contrast?: 'more' | 'less' | 'no-preference'
	readonly motion?: 'reduce' | 'no-preference'
	readonly colors?: 'active' | 'none'
}

/** Describes user-agent metadata accepted by Chromium emulation. */
export interface BrowserUserAgent {
	readonly value: string
	readonly language?: string
	readonly platform?: string
}

/** Describes network and rendering overrides inherited by context pages. */
export interface BrowserEmulationOptions {
	readonly viewport?: BrowserViewport
	readonly user?: BrowserUserAgent
	readonly locale?: string
	readonly timezone?: string
	readonly geolocation?: BrowserGeolocation
	readonly media?: BrowserMedia
	readonly offline?: boolean
	readonly headers?: Readonly<Record<string, string>>
	readonly credentials?: BrowserCredentials
}

/** Returns the context's live pages at call time.
 * @remarks Shared by BrowserEmulationManager and BrowserStorageManager.
 */
export type BrowserPagesFunction = () => readonly BrowserPageInterface[]

/** Configures context-scoped emulation. */
export interface BrowserEmulationManagerInterface {
	/**
	 * Clears the superseded overrides and applies the given ones to every page of the context.
	 */
	apply(options: BrowserEmulationOptions): Promise<void>
	/** Removes every override this manager applied. */
	clear(): Promise<void>
}

/**
 * Configures the emulation manager a context constructs over its pages.
 *
 * @remarks
 * - `emulation` — the overrides every page of the context starts with
 * - `drive` — receives the callback the owning context calls to apply the overrides to each page
 *   it attaches
 */
export interface BrowserEmulationManagerOptions {
	readonly emulation?: BrowserEmulationOptions
	readonly drive?: (attach: (page: BrowserPageInterface) => Promise<void>) => void
}

/** Describes proxy settings used when creating an isolated browser context. */
export interface BrowserProxy {
	readonly server: string
	readonly bypass?: readonly string[]
}

/** Describes the download policy for a browser context. */
export interface BrowserDownloadOptions {
	readonly path: string
	readonly named?: boolean
}

/**
 * Configures a wrapper around an existing browser context.
 *
 * @remarks
 * - `on` — initial event listeners wired at construction
 * - `error` — observer error handler forwarded to the emitter
 * - `id` — existing remote context to wrap; omitted for the default context
 * - `viewport` and `writer` — page defaults and persistence for the context
 * - `downloads` — download policy for the context
 * - `emulation` — emulation overrides inherited by every page of the context
 */
export interface BrowserContextOptions {
	/** Identifies an existing remote context. Omission addresses the default context. */
	readonly id?: string
	/** Sets the default viewport for pages this context creates. */
	readonly viewport?: BrowserViewport
	/** Persists captures and downloads requested through the context's pages. */
	readonly writer?: BrowserWriterInterface
	/** Names each element reference the context's pages issue. Default: a counter the context owns. */
	readonly reference?: BrowserReferenceFunction
	readonly on?: EmitterHooks<BrowserContextEventMap>
	readonly error?: EmitterErrorHandler
	readonly downloads?: BrowserDownloadOptions
	readonly emulation?: BrowserEmulationOptions
}

/**
 * Configures a new isolated browser context.
 * @remarks
 * Inherits page defaults, downloads, emulation, references, and listeners from the wrapper options.
 * - `proxy` — proxy server and bypass list for the new context
 * - `origins` — origins granted universal network access
 * The browser assigns the remote context id.
 */
export interface BrowserIsolateOptions extends Omit<BrowserContextOptions, 'id'> {
	readonly proxy?: BrowserProxy
	readonly origins?: readonly string[]
}

/** Maps the browser-context lifecycle events. */
export type BrowserContextEventMap = {
	readonly page: readonly [page: BrowserPageInterface]
	readonly close: readonly []
}

// === Browser journeys

/** Names and describes a journey built from recorded steps. */
export interface BrowserJourneyInput {
	readonly name: string
	readonly description: string
}

/** Binds a native action's string argument to a literal or to one declared parameter by name. */
export type BrowserJourneyBinding = string | { readonly parameter: string }

/**
 * Declares one parameter a journey takes: its default, or none when it is a secret.
 *
 * @remarks
 * - `default` — the text a replay uses when its inputs omit the parameter
 * - `secret` — if `true`, the parameter binds `type.text` only, has no default, and makes every
 *   `type` step whose `text` binds it secret; if `false` or omitted, the parameter is plain text
 *
 * A parameter's name matches `BROWSER_JOURNEY_PARAMETER_PATTERN`.
 */
export interface BrowserJourneyParameter {
	readonly default?: string
	readonly secret?: boolean
}

/**
 * Names the element an acting step acts on the way a receipt names it, with the record-time
 * evidence a developer reads when a resolution is refused.
 *
 * @remarks
 * - `role` — the element's accessibility role
 * - `name` — the element's exact accessible name, as a literal or a binding
 * - `css` — a CSS selector recorded as evidence; resolution never reads it
 * - `reference` — the record-time element reference, as evidence; resolution never reads it
 */
export interface BrowserJourneyTarget {
	readonly role: string
	readonly name: BrowserJourneyBinding
	readonly css?: string
	readonly reference?: string
}

/**
 * Names the tab a `switch` step moves to, portably.
 *
 * @remarks
 * - `url` and `title` — the tab's address and document title, which resolve the tab from `tabs`
 */
export interface BrowserJourneyTab {
	readonly url: string
	readonly title: string
}

/**
 * Describes one step before it holds an id: a call of a toolset tool with its element or tab named
 * as data.
 *
 * @remarks
 * - `action` — `click`, `type`, `press`, `navigate`, `wait`, `dialog`, `switch`, an adopted page
 *   tool's name, or `unresolved`
 * - `arguments` — the call's arguments; for a native action without `ref` or `tab`, its string
 *   arguments binding a parameter; for a page tool, its literal JSON as sent
 * - `target` — present exactly when a native action takes `ref`
 * - `tab` — present exactly for `switch`
 * - `gap` — on `unresolved`, why the recorder could not express the gesture; preparation refuses
 *   the journey
 */
export interface BrowserJourneyStepInput {
	readonly action: string
	readonly arguments: Readonly<Record<string, BrowserJourneyBinding | JSONValue>>
	readonly target?: BrowserJourneyTarget
	readonly tab?: BrowserJourneyTab
	readonly gap?: string
}

/**
 * Describes a step with its identity: `s` followed by a positive integer, stable across edits and
 * never reused.
 */
export interface BrowserJourneyStep extends BrowserJourneyStepInput {
	readonly id: string
}

/**
 * Describes one user intent as data; `next` is the number the next added step takes.
 *
 * @remarks
 * - `format` — the file format, `BROWSER_JOURNEY_FORMAT_VERSION`
 * - `name` — the journey's name, matching `BROWSER_JOURNEY_NAME_PATTERN`
 * - `description` — what the journey achieves, in one sentence
 * - `start` — the first recorded step's page URL, redacted before storage; absent for an
 *   `about:` page such as `about:blank` or `about:srcdoc`. Edits retain it, including removal
 *   of the first step. Format 1 files without it replay on the current page.
 * - `parameters` — the declared parameters by name
 * - `next` — the number the next added step takes, persisted so a removed id is never reused
 * - `steps` — the steps in order
 */
export interface BrowserJourney {
	readonly format: 1
	readonly name: string
	readonly description: string
	readonly start?: string
	readonly parameters: Readonly<Record<string, BrowserJourneyParameter>>
	readonly next: number
	readonly steps: readonly BrowserJourneyStep[]
}

/** Exposes the result of one atomic journey edit batch. */
export interface BrowserJourneyEditorInterface {
	readonly journey: BrowserJourney
}

/**
 * Carries a journey with the revision the store assigned; `revision` is absent for a journey the
 * store never held.
 */
export interface BrowserJourneyRevision {
	readonly journey: BrowserJourney
	readonly revision?: number
}

/**
 * Describes one change to a journey; `editBrowserJourney` applies a batch to a copy, in order, and
 * refuses it whole on the first invalid edit.
 *
 * @remarks
 * - `add` — inserts `step` with the next id, before or after the step `before` or `after` names
 * - `remove` — removes the step `id` names
 *   `tab`
 * - `declare` — declares the parameter `name` names, which a step binds at the end of the batch
 *
 * A refused batch rejects with `JOURNEY_EDIT`, naming the edit's index and the reason.
 */
export type BrowserJourneyEdit =
	| {
			readonly operation: 'add'
			readonly step: BrowserJourneyStepInput
			readonly before?: string
			readonly after?: string
	  }
	| { readonly operation: 'remove'; readonly id: string }
	| {
			readonly operation: 'update'
			readonly id: string
			readonly arguments?: Readonly<Record<string, BrowserJourneyBinding | JSONValue>>
			readonly target?: BrowserJourneyTarget
			readonly tab?: BrowserJourneyTab
	  }
	| {
			readonly operation: 'declare'
			readonly name: string
			readonly parameter: BrowserJourneyParameter
	  }

/**
 * Describes an edit as the `edit` tool receives it over the wire: an added or updated step can name
 * `ref` instead of a target, converted from the current view before the pure editor runs.
 */
export type BrowserJourneyEditRequest =
	| BrowserJourneyEdit
	| {
			readonly operation: 'add'
			readonly step: Omit<BrowserJourneyStepInput, 'target'> & { readonly ref?: string }
			readonly before?: string
			readonly after?: string
	  }
	| {
			readonly operation: 'update'
			readonly id: string
			readonly ref?: string
			readonly arguments?: Readonly<Record<string, BrowserJourneyBinding | JSONValue>>
	  }

/**
 * Maps the events a recorder emits.
 *
 * @remarks
 * - `start` — recording started
 * - `step` — one step was recorded
 * - `stop` — recording stopped, carrying the recorded steps
 * - `clear` — the recorded steps were dropped
 */
export type BrowserRecorderEventMap = {
	readonly start: readonly []
	readonly step: readonly [step: BrowserJourneyStep]
	readonly stop: readonly [steps: readonly BrowserJourneyStep[]]
	readonly clear: readonly []
}

/**
 * Records the steps of a journey from one source as they happen and turns them into a journey.
 *
 * @remarks
 * - `emitter` — emits `start`, `step`, `stop`, and `clear`
 * - `active` — true while recording; false otherwise
 */
export interface BrowserRecorderInterface {
	readonly emitter: EmitterInterface<BrowserRecorderEventMap>
	readonly active: boolean
	/** Begins recording from the recorder's source. */
	start(): Promise<void>
	/** Stops recording and returns the recorded steps. */
	stop(): Promise<readonly BrowserJourneyStep[]>
	/** Returns the steps recorded so far. */
	steps(): readonly BrowserJourneyStep[]
	/**
	 * Returns the recorded steps as a journey with that name and description, with its parameters
	 * derived: every secret marker declares a secret parameter named after its control's accessible
	 * name in lower camel case, such as `confirmPassword`, falling back to `secret1`, `secret2`, and
	 * so on when the derived name is invalid or taken; `next` is one past the highest id.
	 *
	 * @remarks
	 * The toolset recorder includes an unanswered interrupted action as a gap in this snapshot
	 * without stopping the recording or consuming that action's pending dialog continuation.
	 */
	journey(input: BrowserJourneyInput): BrowserJourney
	/** Drops the recorded steps. */
	clear(): void
	/** Stops recording and releases the recorder's listeners. */
	destroy(): Promise<void>
}

/**
 * Configures a recorder.
 *
 * @remarks
 * - `on` — initial event listeners wired at construction
 * - `error` — observer error handler forwarded to the emitter
 */
export interface BrowserRecorderOptions {
	readonly on?: EmitterHooks<BrowserRecorderEventMap>
	readonly error?: EmitterErrorHandler
}

/**
 * Configures the gesture recorder a page constructs over its CDP session.
 *
 * @remarks
 * - `session` — the page's own CDP session id
 * - `frames` — reads the sessions of the page's out-of-process frames the recorder attaches at
 *   start
 * - `drive` — receives the callback the owning page calls to attach each frame session it adopts
 *   while recording
 * - `assert` — throws the page's closed error when the page is closed
 */
export interface BrowserCodegenOptions extends BrowserRecorderOptions {
	readonly session: string
	readonly frames?: () => readonly string[]
	readonly drive?: (attach: (session: string) => Promise<void>) => void
	readonly assert?: () => void
}

/**
 * Describes what became of one action the toolset performed.
 *
 * @remarks
 * - `action` — the tool's name
 * - `start` — the view's URL before dispatch, with registered secrets redacted
 * - `arguments` — the call's arguments, without the text of a secret `type`
 * - `target` — the element the call's reference resolved to, captured before the input was
 *   dispatched: its role, exact accessible name, reference, and, in the page placement, frame
 *   only when it differs from the dispatching page's main frame
 * - `tab` — the tab a `switch` moved to, or the popup a `click`, a `type` with `submit`, or a
 *   `press` of Enter opened and moved the view to
 * - `secret` — if `true`, the action was a secret `type`
 * - `outcome` — how the action ended
 * - `stage` and `reason` — the stage and reason of the navigation the action settled, when one
 *   started
 * - `receipt` — the receipt line the tool returned
 * - `elapsed` — the milliseconds the action took
 */
export interface BrowserAction {
	readonly action: string
	readonly start?: string
	readonly arguments: Readonly<Record<string, JSONValue>>
	readonly target?: {
		readonly role: string
		readonly name: string
		readonly reference: string
		readonly frame?: string
	}
	readonly tab?: BrowserJourneyTab
	readonly secret?: boolean
	readonly outcome: BrowserStepOutcome
	readonly stage?: BrowserNavigationStage
	readonly reason?: BrowserNavigationReason
	readonly receipt: string
	readonly elapsed: number
}

/**
 * Names how one step ended.
 *
 * @remarks
 * - `done` — the action completed
 * - `refused` — the toolset refused the action
 * - `timeout` — the text a `wait` names did not appear
 * - `interrupted` — a dialog opened during the input, which stays pending until a `dialog` step
 */
export type BrowserStepOutcome = 'done' | 'refused' | 'timeout' | 'interrupted'

/**
 * Names how a run ended.
 *
 * @remarks
 * - `complete` — every step completed
 * - `stopped` — a step did not complete, and no step after it ran
 * - `aborted` — the call's signal aborted the run
 */
export type BrowserRunOutcome = 'complete' | 'stopped' | 'aborted'

/**
 * Carries a performed call's tool result beside its structured action, present when the call
 * reached a handler, and the value a failed handler threw.
 *
 * @remarks
 * - `result` — the tool result `tools.execute` returns for the same call
 * - `action` — what became of the action; absent for a call the manager refused before any handler
 * - `fault` — the value the handler threw, by identity, so a copy of the result keeps a coded
 *   `BrowserError`; absent when `result.success` is `true` and for a call the manager settled
 *   before any handler. `JSON.stringify` writes only its own enumerable properties, which for a
 *   `BrowserError` are `name`, `code`, and `context`
 */
export interface BrowserToolsetResult {
	readonly result: ToolResult
	readonly action?: BrowserAction
	readonly fault?: unknown
}

/** Identifies one form-submission observation and the frames it watches. */
export interface BrowserToolObservation {
	readonly token: number
	readonly frames: Set<BrowserFrameInterface>
}

/** Carries the initial command outcome and the receipt deadline. */
export interface BrowserToolSettlement {
	readonly first: boolean
	readonly deadline: number
}

/** Retains an accepted projection row and its footer eligibility. */
export interface BrowserWindowRow {
	readonly index: number
	readonly row: string
	readonly heading: readonly string[]
	readonly eligible: boolean
}

/** Names the UTF-16 boundaries of a reference span. */
export type BrowserTextRange = readonly [start: number, end: number]

/** Exposes completion after every teardown step has run. */
export interface BrowserTeardownInterface {
	readonly result: Promise<unknown>
}

/** Supplies the nodes, location, limits, and secrets for an outline projection. */
export interface BrowserOutlineRowsInput {
	readonly nodes: readonly BrowserOutlineNode[]
	readonly url: string
	readonly limit: number
	readonly secrets: readonly string[]
}

/**
 * Projects outline nodes into wrapped lines while retaining listing totals and focus.
 *
 * @remarks
 * - `listed` — the references the projection has listed so far, within `limit`
 * - `found` — the references the projection has met so far, listed or not
 * - `focus` — the rendered row of the focused reference the projection met, if any
 */
export interface BrowserOutlineRowsInterface extends IteratorObject<BrowserLine, undefined> {
	readonly listed: number
	readonly found: number
	readonly focus: string | undefined
	/** Yields the next wrapped line of the outline projection. */
	next(): IteratorResult<BrowserLine, undefined>
}

/**
 * Supplies the start node and the index an outline ancestor walk reads.
 *
 * @remarks
 * - `node` — the first node the walk yields; `undefined` yields nothing
 * - `index` — the outline nodes keyed by `session:id`, which resolves each node's parent
 */
export interface BrowserOutlineAncestorsInput {
	readonly node: BrowserOutlineNode | undefined
	readonly index: ReadonlyMap<string, BrowserOutlineNode>
}

/** Traverses outline parents lazily through an index. */
export interface BrowserOutlineAncestorsInterface extends IteratorObject<
	BrowserOutlineNode,
	undefined
> {
	/** Yields the next outline node, starting with the input node, then each parent. */
	next(): IteratorResult<BrowserOutlineNode, undefined>
}

/** Wraps one semantic line while retaining its continuation and reference boundaries. */
export interface BrowserLineWrapInterface extends IteratorObject<BrowserLine, undefined> {
	/** Yields the next wrapped line, marking each continuation with a leading arrow. */
	next(): IteratorResult<BrowserLine, undefined>
}

/** Yields the positive ordinals that name fallback secret parameters. */
export interface BrowserOrdinalsInterface extends IteratorObject<number, undefined> {
	/** Yields the next positive ordinal, starting at 1. */
	next(): IteratorYieldResult<number>
}

/** Executes a tool action and returns its body and footer. */
export type BrowserToolHandler = (
	args: Readonly<Record<string, unknown>>,
	context: ToolContext,
) => Promise<readonly [body: string, footer: string]>

/**
 * Owns the toolset while a replay runs; `destroy` releases it.
 *
 * @remarks
 * - `token` — the caller identity an action carries as `context.caller` to run under the hold
 * - `name` — the name of the journey the hold replays
 */
export interface BrowserHoldInterface {
	readonly token: string
	readonly name: string
	/** Releases the toolset to the calls behind the hold. */
	destroy(): void
}

/**
 * Configures one hold over a toolset.
 *
 * @remarks
 * - `release` — returns the toolset to the calls behind the hold; the first `destroy` calls it
 */
export interface BrowserHoldOptions {
	readonly release: () => void
}

/**
 * Describes one replayed step; `action`, `trigger`, and `result` carry the meaning of the skill's
 * `JournalStep` fields.
 *
 * @remarks
 * - `id` — the step's id
 * - `action` — the step's action
 * - `trigger` — a target's exact name for `click` and `type`; the key for `press`; the URL for
 *   `navigate`; the text for `wait`; the tab's title for `switch`; `accept` or `dismiss` for
 *   `dialog`; the tool's name for a page tool
 * - `arguments` — the call's arguments with the bindings substituted, without a secret's value
 * - `outcome`, `stage`, and `reason` — as the step's `BrowserAction` reports them
 * - `result` — the step's receipt, or the refusal that stopped the run at the step
 * - `capture` — the file name of the step's capture from a trusted view that declares
 *   `screenshot`, such as `s2.png`
 * - `elapsed` — the milliseconds the step took
 */
export interface BrowserRunStep {
	readonly id: string
	readonly action: string
	readonly trigger: string
	readonly arguments: Readonly<Record<string, JSONValue>>
	readonly outcome: BrowserStepOutcome
	readonly stage?: BrowserNavigationStage
	readonly reason?: BrowserNavigationReason
	readonly result: string
	readonly capture?: string
	readonly elapsed: number
}

/**
 * Describes one run of a journey; `inputs` omits secret values; `fault` carries the run file's
 * write failure or the failure that stopped it before a step ran.
 *
 * @remarks
 * - `format` — the file format, `BROWSER_JOURNEY_FORMAT_VERSION`
 * - `id` — the run id, the ISO time with `-` for `:` followed by `-` and 4 hexadecimal digits
 * - `journey` and `revision` — the journey replayed and the revision the store held it at
 * - `inputs` — the parameter values the run used, without a secret's value
 * - `steps` — the replayed steps in order
 * - `outcome` — how the run ended
 * - `output` — the `console` and `error` events of a trusted view that declares `emitter`,
 *   during the run; absent for an untrusted view and for a journey with a secret parameter
 * - `elapsed` — the milliseconds the run took
 * - `fault` — why writing the run file failed or why it stopped before a step ran
 */
export interface BrowserRun {
	readonly format: 1
	readonly id: string
	readonly journey: BrowserJourney
	readonly revision?: number
	readonly inputs: Readonly<Record<string, string>>
	readonly steps: readonly BrowserRunStep[]
	readonly outcome: BrowserRunOutcome
	readonly output?: readonly string[]
	readonly elapsed: number
	readonly fault?: string
}

/**
 * Configures one replay.
 *
 * @remarks
 * - `on` — initial event listeners wired at construction
 * - `error` — observer error handler forwarded to the emitter
 * - `inputs` — each parameter's value by name, merged over the parameters' defaults
 * - `runs` — the store the run is written to; omitting it writes no run
 */
export interface BrowserReplayOptions {
	readonly on?: EmitterHooks<BrowserReplayEventMap>
	readonly error?: EmitterErrorHandler
	readonly inputs?: Readonly<Record<string, string>>
	readonly runs?: BrowserRunStoreInterface
}

/**
 * Maps the events a replay emits.
 *
 * @remarks
 * - `step` — one step was replayed
 */
export type BrowserReplayEventMap = { readonly step: readonly [step: BrowserRunStep] }

/**
 * Replays one journey over a toolset.
 *
 * @remarks
 * - `emitter` — emits `step`
 */
export interface BrowserReplayInterface {
	readonly emitter: EmitterInterface<BrowserReplayEventMap>
	/**
	 * Prepares the journey, holds the toolset, performs each step in order, and resolves with the
	 * run, which stops at the first step that did not complete. Rejects with a coded `BrowserError`
	 * at preparation, before any side effect, and on a destroyed toolset.
	 *
	 * @remarks
	 * When the journey carries `start`, navigates the current tab there before resolving s1,
	 * using the toolset's schemes and navigation settlement. A refused or unsettled start
	 * stops the run before s1 and retains the navigation failure in `fault`. Without `start`,
	 * resolves steps against the current page.
	 */
	execute(options?: BrowserCallOptions): Promise<BrowserRun>
}

/** Exposes the result of one prepared replay execution. */
export interface BrowserReplayExecutionInterface {
	readonly result: Promise<BrowserRun>
}

/** Configures one page of a store listing, with cancellation. */
export interface BrowserStorePageOptions extends BrowserStoreOptions {
	readonly offset?: number
	readonly limit?: number
}

/**
 * Carries the signal a store call honours.
 *
 * @remarks
 * - `signal` — aborts the call; the promise rejects with `signal.reason`
 */
export interface BrowserStoreOptions {
	readonly signal?: AbortSignal
}

/**
 * Names one entry a listing could not read.
 *
 * @remarks
 * - `name` — the entry's name, without its directory
 * - `reason` — a path-free reason clause composed by the store
 */
export interface BrowserStoreFault {
	readonly name: string
	readonly reason: string
}

/** Identifies the parameter binding that failed journey validation. */
export interface BrowserJourneyValidationContext {
	readonly parameter: string
	readonly step: string
	readonly field: string
}

/**
 * Configures pagination over a journey store listing.
 *
 * @remarks
 * - `signal` — cancels pending store reads
 * - `empty` — stops iteration after an empty truncated page when true, preventing repeated polling at offset 0. Default: `false`
 */
export interface BrowserJourneyPagesOptions {
	/** Cancels pending store reads. */
	readonly signal: AbortSignal
	/** Stops iteration after an empty truncated page when true. */
	readonly empty?: boolean
}

/** Iterates pages of journey revisions from a store. */
export interface BrowserJourneyPagesInterface extends AsyncIterableIterator<
	BrowserStorePage<BrowserJourneyRevision>
> {
	/** Resolves the next page of the store listing at the retained offset, and ends after the last page. */
	next(): Promise<IteratorResult<BrowserStorePage<BrowserJourneyRevision>, undefined>>
}

/**
 * Carries one page of a listing with the entries it could not read.
 *
 * @remarks
 * - `entries` — the entries of the page, in order
 * - `truncated` — true when more entries follow the page; false otherwise
 * - `faults` — the entries the listing could not read
 */
export interface BrowserStorePage<T> {
	readonly entries: readonly T[]
	readonly truncated: boolean
	readonly faults: readonly BrowserStoreFault[]
}

/** Constrains a journey write atomically at the store. */
export interface BrowserJourneyWriteOptions extends BrowserStoreOptions {
	/** Requires the saved journey to have this positive revision. */
	readonly revision?: number
	/** If true, requires absence and refuses revision; false is the same as omission. */
	readonly exclusive?: boolean
}

/** Keeps journeys by name with a revision per write. */
export interface BrowserJourneyStoreInterface {
	/**
	 * Returns the journey saved under `name` with its revision, or `undefined` when none is saved.
	 * Rejects with `STORE_FILE` for a malformed entry, `STORE_FORMAT` for an
	 * unknown format, and `STORE_ACCESS` for a permission error, each naming the path.
	 */
	get(name: string, options?: BrowserStoreOptions): Promise<BrowserJourneyRevision | undefined>
	/**
	 * Saves the journey under its name with the next revision and returns it.
	 *
	 * @remarks
	 * Rejects with `JOURNEY_STALE` when `revision` does not match a saved journey or
	 * `exclusive: true` finds an existing journey, and with `STORE_LOCKED` when another
	 * write holds the name. Omitting both conditions permits replacement. Supplying both
	 * conditions, or a revision that is not a positive safe integer, rejects with `ARGUMENT`
	 * before writing. Revisions keep advancing across deletion and recreation.
	 */
	set(
		journey: BrowserJourney,
		options?: BrowserJourneyWriteOptions,
	): Promise<BrowserJourneyRevision>
	/**
	 * Removes the journey saved under `name` and keeps its revision count, so a recreated journey
	 * continues it; a missing name is a no-op. Rejects with `STORE_LOCKED` when another
	 * write holds the name.
	 */
	delete(name: string, options?: BrowserStoreOptions): Promise<void>
	/**
	 * Returns one page of the saved journeys sorted by name, starting at `offset` and holding at
	 * most `limit` entries, with the entries it could not read in `faults`.
	 */
	list(options?: BrowserStorePageOptions): Promise<BrowserStorePage<BrowserJourneyRevision>>
}

/**
 * Names the run directory a store created, as data.
 *
 * @remarks
 * - `id` — the run id
 * - `directory` — the run directory the store created; absent for a store without directories.
 *   A capture is written through the store's `capture` method, never by the caller.
 */
export interface BrowserRunSlot {
	readonly id: string
	readonly directory?: string
}

/** Keeps runs by the journey name and run id the run carries. */
export interface BrowserRunStoreInterface {
	/**
	 * Saves a standalone PNG under the runs root without replacing an existing file.
	 * @param bytes - PNG bytes to persist
	 * @param options - Cancellation options
	 * @returns Absolute path of the saved image
	 * @remarks Stores without standalone file storage omit this capability.
	 */
	write?(bytes: Uint8Array, options?: BrowserStoreOptions): Promise<string>
	/** Mints a run id for the journey and creates its run directory exclusively. */
	create(name: string, options?: BrowserStoreOptions): Promise<BrowserRunSlot>
	/** Returns the run stored under the journey name and id, or `undefined` when none is stored. */
	get(name: string, id: string, options?: BrowserStoreOptions): Promise<BrowserRun | undefined>
	/** Writes the run under the journey name and the run id it carries. */
	set(run: BrowserRun, options?: BrowserStoreOptions): Promise<void>
	/**
	 * Writes capture bytes under the name into the run directory `create` created for the slot.
	 * @param slot - Slot created by this store
	 * @param name - Capture file name
	 * @param bytes - Screenshot bytes to persist
	 * @param options - Cancellation options
	 * @returns Name the step records, or `undefined` for a store without directories
	 * @throws {@link BrowserError} Thrown with `STORE_PATH` when this store did not create the slot.
	 */
	capture(
		slot: BrowserRunSlot,
		name: string,
		bytes: Uint8Array,
		options?: BrowserStoreOptions,
	): Promise<string | undefined>
	/** Removes the run stored under the journey name and id; a missing run is a no-op. */
	delete(name: string, id: string, options?: BrowserStoreOptions): Promise<void>
	/**
	 * Removes every run and created slot of a journey and returns their count, including unsaved
	 * slots; a missing name returns zero. File stores exclude concurrent allocation with the
	 * journey lock and refuse a held lock with `STORE_LOCKED`.
	 * @param name - Journey name
	 * @param options - Cancellation options
	 * @returns Number of removed runs, including unsaved slots
	 */
	clear(name: string, options?: BrowserStoreOptions): Promise<number>
	/**
	 * Returns one page of the journey's runs, starting at `offset` and holding at most `limit`
	 * entries, with the entries it could not read in `faults`.
	 */
	list(name: string, options?: BrowserStorePageOptions): Promise<BrowserStorePage<BrowserRun>>
}

/**
 * Configures the journey toolset a toolset constructs.
 *
 * @remarks
 * - `store` — keeps the journeys the tools record, list, edit, and replay
 * - `runs` — keeps each replay's run and saves standalone images when it provides `write`
 * - `limit` — positive integer listing cap in characters; Default: the owner's `limit`, including direct construction
 * - `readonly` — if `true`, refuses `record`, `save`, `edit`, and `forget` before any store access, and
 *   `replay` still writes runs; if `false` or omitted, every tool runs
 */
export interface BrowserJourneyOptions {
	readonly store: BrowserJourneyStoreInterface
	readonly runs?: BrowserRunStoreInterface
	readonly limit?: number
	readonly readonly?: boolean
}

/**
 * Configures a journey toolset over a toolset: the journey options and the owner's notes.
 *
 * @remarks
 * - `notes` — returns and consumes the notes the owning toolset appends to each journey tool's
 *   receipt
 */
export interface BrowserJourneyToolsetOptions extends BrowserJourneyOptions {
	readonly notes?: () => string
}

/**
 * Registers the journey tools over a toolset and owns the recording and the active replay.
 *
 * @remarks
 * - `recording` — the name of the journey being recorded, if any
 * - `replaying` — the name of the journey being replayed, if any
 */
export interface BrowserJourneyToolsetInterface {
	readonly recording: string | undefined
	readonly replaying: string | undefined
	/**
	 * Aborts the active replay and waits for it, stops a recording without saving it, and removes
	 * the journey tools the manager still holds under the instances it added. Idempotent.
	 */
	destroy(): Promise<void>
}

/**
 * Configures one journey recording.
 *
 * @remarks
 * - `open` — creates the recorder the recording starts
 * - `signal` — aborts the start of the recording
 */
export interface BrowserJourneyRecordOptions {
	readonly open: () => Promise<BrowserRecorderInterface>
	readonly signal: AbortSignal
}

/** Owns one journey recording from its reservation through save or teardown. */
export interface BrowserJourneyRecordInterface {
	readonly name: string
	/** Reports whether the recording failed to start or was destroyed. */
	readonly closed: boolean
	/** The started recorder while the recording is open, else `undefined`. */
	readonly recorder: BrowserRecorderInterface | undefined
	/** Opens and starts the recorder; a failure closes the recording and destroys the recorder. */
	start(): Promise<void>
	/** Closes the recording and destroys a started recorder. */
	destroy(): Promise<void>
}

// === Browser codegen

/** Names the target language for a compiled codegen script. */
export type BrowserCodegenLanguage = 'javascript' | 'typescript'

/**
 * Carries the module `compileBrowserJourney` emits with the gap steps that refuse it.
 *
 * @remarks
 * - `source` — the standalone module, which imports only `@orkestrel/browser`
 * - `gaps` — one entry per gap step, in step order; the module throws at the first before any
 *   step and marks each with a comment at its position
 */
export interface BrowserCodegenScript {
	readonly source: string
	readonly gaps: readonly string[]
}

/** Carries a sanitized gesture from the page listener without password values. */
export interface BrowserCodegenGesture {
	readonly event: 'click' | 'input' | 'change' | 'keydown' | 'focusout' | 'submit' | 'unsupported'
	readonly index: number
	readonly top: boolean
	readonly control: 'text' | 'password' | 'select' | 'multiple' | 'option' | 'other'
	readonly form: boolean
	readonly detail?: number
	readonly key?: 'Enter'
	readonly value?: string
	readonly secret?: true
	readonly roundtrip?: boolean
	readonly gap?: string
}

// === Browser reading

/**
 * Describes the options for one slice of a reading's Markdown or plain-text projection.
 *
 * @remarks
 * - `distill` — if `true`, projects the distilled document; if `false`, projects the whole
 *   document. Default: `false`
 * - `offset` — the character index the slice starts at, a non-negative integer. Default: `0`
 * - `limit` — the most characters the slice holds, a positive integer. Default: unbounded
 *
 * Characters are UTF-16 code units, the unit `String.prototype.length` counts.
 */
export interface BrowserReadOptions {
	readonly distill?: boolean
	readonly offset?: number
	readonly limit?: number
}

/**
 * Describes one slice of a reading's projection.
 *
 * @remarks
 * - `text` — the characters of the slice
 * - `offset` — the character index the slice starts at
 * - `total` — the character count of the whole projection
 *
 * The projection continues past the slice while `offset + text.length < total`, and the next
 * slice starts at that sum.
 */
export interface BrowserReadResult {
	readonly text: string
	readonly offset: number
	readonly total: number
}

/**
 * Reads the navigation epoch of the frame a reading was captured from.
 *
 * @returns The frame's current navigation epoch
 */
export type BrowserEpochFunction = () => number

/**
 * Describes the captured document a reading is built from.
 *
 * @remarks
 * - `url` — the document URL, which each projection resolves relative links against
 * - `title` — the document title
 * - `html` — the serialized document HTML
 * - `epoch` — the navigation epoch recorded when the capture was issued. Default: the value
 *   `navigation` returns at construction
 * - `navigation` — reads the source's navigation epoch at the moment of the call; a reading
 *   built without it never reports stale
 *
 * A view, frame, or element captures rendered markup by importing its root into an HTML
 * document without a window, so that nothing in the copy loads or runs, and pruning the copy
 * against the live document's computed styles. The live document is never written.
 * - A root or flat-tree ancestor in its own document with `display: none` yields empty HTML.
 * - Descendants with `display: none` are removed.
 * - Text under `visibility: hidden` or `collapse`, and invisible elements without children,
 *   are removed; visible descendants of invisible elements remain.
 * - A child node of an element with an open shadow root is removed when no slot takes it or
 *   when its slot sits under an element whose computed `display` is `none`.
 * - Closed `details` keeps only its first `summary` child. Elements with `content-visibility:
 *   hidden`, and `canvas`, `video`, and `audio` elements, lose their child nodes.
 * - SVG `switch` keeps the child element with client rects, or its first child element when
 *   none has rects, including definitions referenced by `use`. Other branches are removed.
 * Forms, rendered dialogs, and buttons become neutral carriers. Text fields and textareas
 * carry live values; empty text fields and textareas carry visible placeholders. Selects carry the selected
 * label, or displayed option and group labels in a listbox's client area. Named graphics carry
 * one explicit alternative; printed button text takes precedence over its accessible name.
 * Links carry resolved live addresses. Region elements remain available to distillation.
 * Carriers and block `div`, `summary`, and `details` elements receive `br` separators around their
 * contents. The `html` handle is this normalized capture, not the original DOM serialization.
 * Direct element reads apply the same ancestor visibility and child-pruning rules.
 * Password and hidden inputs are removed entirely, including in the data-only fallback for
 * detached roots and documents without a window. Active floor elements are dropped.
 * Checkbox, radio, range, and color values aren't printed text. Native control captions,
 * localized dates, invalid or intermediate number edits, and MathML are omitted rather than
 * guessed. A file input carries its sole filename; native multiple-file summaries are omitted.
 * Valid committed numbers carry their live value.
 * Opacity, clipping outside listboxes, size, position, and `content-visibility: auto` remove
 * nothing. Shadow-root text, generated content, text transformations, localized number
 * formatting, textarea clipping, and significant spaces are outside the capture's fidelity.
 * Caller-supplied HTML is parsed as given; projection options and their safety floors apply.
 */
export interface BrowserContentInput {
	readonly url: string
	readonly title: string
	readonly html: string
	readonly epoch?: number
	readonly navigation?: BrowserEpochFunction
}

/**
 * Represents one captured document, parsed one time and projected to Markdown or plain text in
 * bounded slices.
 *
 * @remarks
 * - `url` — the document URL at capture
 * - `title` — the document title at capture
 * - `html` — the parsed captured and normalized document handle every projection reads;
 *   caller-supplied HTML remains as supplied
 * - `stale` — true when the source frame has navigated or detached since the capture; false
 *   otherwise
 *
 * Each projection runs over the whole document by default and over
 * `html.distill({ base: url })` with `distill: true`. A reading computes each projection one time and cuts every slice from
 * it, so successive slices of one reading and mode share one `total`.
 */
export interface BrowserContentInterface {
	readonly url: string
	readonly title: string
	readonly html: HTMLInterface
	readonly stale: boolean
	/**
	 * Returns a slice of the document rendered as Markdown. A bounded slice ends after the
	 * last line break in its window when one lies past `offset`, and at `limit` characters
	 * otherwise.
	 */
	markdown(options?: BrowserReadOptions): BrowserReadResult
	/**
	 * Returns a slice of the document rendered as structural plain text, cut by the rule
	 * `markdown` applies.
	 */
	text(options?: BrowserReadOptions): BrowserReadResult
}

// === Browser frame

/** Resolves the current CDP session for a frame id.
 * @remarks Shared by BrowserFrame, BrowserElementManager, and BrowserPageElement.
 */
export type BrowserSessionFunction = (frame: string) => Promise<string>

/**
 * Describes an accessibility or CSS query within an optional element reference.
 *
 * @remarks
 * - `exact` — if `true`, `name` matches the whole accessible name after whitespace normalization,
 *   case-sensitively; if `false` or omitted, `name` matches a case-insensitive substring
 */
export interface BrowserElementQuery {
	readonly role?: string
	readonly name?: string
	readonly css?: string
	readonly within?: string
	readonly exact?: boolean
}

/**
 * Configures a text or element wait, including whether absence satisfies it.
 *
 * @remarks
 * - `absent` — if `true`, the wait resolves when the body's `innerText` lacks the text or no
 *   element matches; if `false` or omitted, when the text is present or an element matches.
 *   A condition that already holds resolves at the first check
 */
export interface BrowserWaitOptions extends BrowserCallOptions {
	readonly absent?: boolean
}

/** Configures an outline's element limit and optional subtree. */
export interface BrowserOutlineOptions extends BrowserCallOptions {
	readonly limit?: number
	readonly within?: string
	readonly secrets?: readonly string[]
}

/** Distinguishes searchable text from generated syntax and actionable references. */
export interface BrowserLineSpan {
	readonly category: 'text' | 'syntax' | 'reference'
	readonly text: string
}

/** Carries the ordered spans of one addressed document line. */
export interface BrowserLine {
	readonly spans: readonly BrowserLineSpan[]
}

/** Carries document-order lines, element counts, and the focused element's row. */
export interface BrowserOutline {
	readonly url: string
	readonly title: string
	readonly lines: readonly BrowserLine[]
	/** Referenced rows carried in this outline. */
	readonly listed: number
	/** Referenced nodes in the complete outline tree. */
	readonly found: number
	readonly focus: string | undefined
}

/** Configures a fresh line window within a whole-result character limit.
 * @remarks
 * - `from` — first line, inclusive. Default: 1
 * - `to` — last line, inclusive. Default: as many lines as fit
 * - `search` — words whose best in-range match opens the window; a range miss reports the
 *   first page-wide best match only when it carries an element reference, without moving
 *   the window; otherwise it keeps the plain miss. Unquoted misses appear before the footer;
 *   quoted best matches and in-range hits stay under the header
 * - `limit` — character room including the header and footer. Default: the toolset limit
 */
export interface BrowserToolsetReadOptions extends BrowserCallOptions {
	readonly from?: number
	readonly to?: number
	readonly search?: string
	readonly limit?: number
}

/** Describes the projection and context of one bounded reading window. */
export interface BrowserPassage {
	readonly url: string
	readonly title: string
	readonly lines: readonly BrowserLine[]
	readonly from: number
	readonly to?: number
	readonly search?: string
	readonly tabs: readonly BrowserTab[]
	readonly changed: boolean
	readonly note?: string
}

/** Carries the opening line and optional search text of an addressed window. */
export interface BrowserSearch {
	readonly from: number
	readonly text?: string
}

/** Carries a receipt's capture or the bounded reason no capture was available. */
export interface BrowserCaptureResult {
	readonly outline?: BrowserOutline
	readonly note?: string
	readonly tabs: readonly BrowserTab[]
	readonly focus: string | undefined
}

/** Associates an outline row with its frame, session, and optional actionable reference. */
export interface BrowserOutlineNode extends BrowserAXNode {
	readonly session: string
	readonly reference: string | undefined
	readonly tool?: string
}

/** Retains both session-local and page-composed element geometry. */
export interface BrowserElementGeometry {
	readonly local: BrowserQuad
	readonly page: BrowserQuad
}

/** Identifies a manager failure without inventing an element reference. */
export interface BrowserElementSubject {
	readonly subject: string
}

/**
 * Identifies the refusal an element action reports.
 *
 * @remarks
 * `UNTRUSTED` names an action an untrusted event cannot perform on a current reference, such as
 * opening a file chooser or another browsing context; a fresh reference changes nothing.
 */
export type BrowserElementReason =
	| 'GONE'
	| 'HIDDEN'
	| 'OCCLUDED'
	| 'DISABLED'
	| 'UNTRUSTED'
	| 'UNKNOWN'

/**
 * Describes how an element action reports one refusal its compiled in-page check throws: the
 * reason, and the detail that follows the element's name, or `undefined` for the reason's own
 * wording.
 */
export interface BrowserElementRefusal {
	readonly reason: BrowserElementReason
	readonly detail: string | undefined
}

/** Allocates the next reference from the owning browser context.
 * @remarks
 * Within a tab, a link retains its previous document's reference when its role, accessible name,
 * and resolved href match exactly one link in each document. Other elements receive fresh
 * references after navigation; buttons never carry. Allocation never reuses a number.
 */
export type BrowserReferenceFunction = () => string

/** Resolves the page-owned isolated world for a particular frame and session.
 * @remarks Shared by BrowserElementManager and BrowserPageElement.
 */
export type BrowserElementWorldFunction = (
	frame: string,
	session: string,
	options?: BrowserCallOptions,
) => Promise<number>

/** Waits for the current document's DOM readiness.
 * @remarks Shared by BrowserElementManager and BrowserPageElement.
 */
export type BrowserReadinessFunction = (options?: BrowserCallOptions) => Promise<void>

/**
 * Provides the protocol and ownership boundaries used by a page element manager.
 *
 * @remarks
 * Shared by BrowserElementManager and BrowserPageElement.
 * - `steps` — the navigation steps the page accepts from the session that owns each frame
 */
export interface BrowserElementManagerInput {
	readonly navigation: (frame: string) => number
	readonly steps: EmitterInterface<BrowserNavigationEventMap>
	readonly page: BrowserPageInterface
	readonly client: CDPClientInterface
	readonly session: string
	readonly resolve: BrowserSessionFunction
	readonly world: BrowserElementWorldFunction
	readonly reference: BrowserReferenceFunction
	readonly ready: BrowserReadinessFunction
	/** Discards readiness after context loss and waits for the destination document. */
	readonly recover: BrowserReadinessFunction
}

/** Provides actions and reading through a stable document element reference. */
export interface BrowserElementInterface {
	readonly reference: string
	readonly role: string
	readonly name: string
	/**
	 * Clicks the element, refusing with a coded `BrowserError` when it is gone, hidden,
	 * covered, or disabled.
	 */
	click(options?: BrowserCallOptions): Promise<void>
	/**
	 * Replaces the value of a text control with `value`, dispatching the input events that typing
	 * fires.
	 */
	fill(value: string, options?: BrowserCallOptions): Promise<void>
	/**
	 * Selects the options of a `select` element whose value or label matches `values`, dispatching
	 * `input` and `change`.
	 */
	select(values: readonly string[], options?: BrowserCallOptions): Promise<void>
	/** Moves focus to the element. */
	focus(options?: BrowserCallOptions): Promise<void>
	/**
	 * Captures the element's rendered markup with its document's URL and title as a reading whose
	 * `stale` flag tracks later navigations of that document; {@link BrowserContentInput} defines
	 * the rendered markup.
	 */
	read(options?: BrowserCallOptions): Promise<BrowserContentInterface>
	/**
	 * Submits the form the element belongs to. The CDP placement focuses the element and presses
	 * Enter through a trusted key pair, sending the release even after an abort; the DOM
	 * placement calls the form's `requestSubmit()` and reports the outcome through a `submit`
	 * listener.
	 */
	submit(options?: BrowserCallOptions): Promise<void>
}

/** Provides trusted page input and capture for a referenced element. */
export interface BrowserPageElementInterface extends BrowserElementInterface {
	/** The id of the frame whose document holds the element. */
	readonly frame: string
	/** Moves the pointer onto the element with a trusted mouse event. */
	hover(options?: BrowserCallOptions): Promise<void>
	/**
	 * Focuses the element and presses `key` through a trusted key pair, sending the release even
	 * after an abort.
	 */
	press(key: string, options?: BrowserCallOptions): Promise<void>
	/** Sets the files of a file input to `files`, as paths the browser reads. */
	upload(files: readonly string[], options?: BrowserCallOptions): Promise<void>
	/** Drags the element onto the center of `target` with trusted pointer events. */
	drag(target: BrowserPageElementInterface, options?: BrowserCallOptions): Promise<void>
	/**
	 * Resolves the element's content quad in page coordinates, composed through every frame between
	 * the element and the page.
	 */
	quad(options?: BrowserCallOptions): Promise<BrowserQuad>
	/** Captures the page clipped to the element's box. */
	screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>
}

/**
 * Supplies one referenced page element: its manager's boundaries and its own outline row.
 *
 * @remarks
 * - `description` — reads the element's current outline row, which supplies its role and name
 * - `node` — the outline row the reference was bound to
 * - `backend` — the backend node id of the element, mirroring the CDP `backendNodeId` field
 * - `frame` — the id of the frame whose document holds the element
 * - `current` — reports whether the reference still names the element in its document
 * - `point` — composes a point in `frame` into page coordinates
 */
export interface BrowserPageElementInput extends BrowserElementManagerInput {
	readonly description: () => BrowserOutlineNode
	readonly node: BrowserOutlineNode & { readonly reference: string }
	readonly backend: number
	readonly frame: string
	readonly current: () => boolean
	readonly point: (
		frame: string,
		point: BrowserPoint,
		options?: BrowserCallOptions,
	) => Promise<BrowserPoint>
}

/** Captures, queries, and retains references to a view's elements. */
export interface BrowserElementManagerInterface<
	TElement extends BrowserElementInterface = BrowserElementInterface,
> {
	/**
	 * Captures the view's document as a document-order outline, binding a reference to each
	 * interactive element and bounding the referenced rows by `limit`. The outline carries
	 * wrapped lines and names the focused referenced row even past `limit`.
	 */
	outline(options?: BrowserOutlineOptions): Promise<BrowserOutline>
	/**
	 * Returns the elements matching `query` by role, case-insensitive accessible-name substring, or
	 * CSS selector, within an optional referenced element.
	 */
	find(query: BrowserElementQuery, options?: BrowserCallOptions): Promise<readonly TElement[]>
	/**
	 * Resolves with the elements matching `query` after a mutation or a finished transition or animation produces a match, or after none
	 * matches when `absent` is set; rejects at the deadline or on abort.
	 */
	wait(query: BrowserElementQuery, options?: BrowserWaitOptions): Promise<readonly TElement[]>
	/**
	 * Returns the element a reference names, or `undefined` when the reference is unknown or was
	 * dropped.
	 */
	element(reference: string): TElement | undefined
	/** Returns every element the manager holds a reference to. */
	elements(): readonly TElement[]
	/** Drops every reference the manager holds. */
	clear(): void
}

/** Maps the `console` and `error` events of a view that observes its document's output. */
export type BrowserViewEventMap = {
	readonly console: readonly [message: BrowserConsoleMessage]
	readonly error: readonly [error: BrowserPageError]
}

/**
 * Provides the document operations shared by remote and DOM-native views.
 *
 * @remarks
 * - `emitter` — reports the document's `console` calls and uncaught `error` exceptions; a view
 *   that cannot observe its document's output omits it
 * - `screenshot` — captures the view's image bytes; a view that cannot capture omits it
 */
export interface BrowserViewInterface<E extends BrowserElementInterface = BrowserElementInterface> {
	readonly url: string
	readonly trusted: boolean
	readonly elements: BrowserElementManagerInterface<E>
	readonly emitter?: EmitterInterface<BrowserViewEventMap>
	/** Captures PNG or JPEG bytes of the view. */
	screenshot?(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>
	/** Resolves the document title. */
	title(options?: BrowserCallOptions): Promise<string>
	/**
	 * Captures the document URL, title, and rendered markup as a reading whose `stale` flag tracks
	 * later navigations; {@link BrowserContentInput} defines the rendered markup.
	 */
	read(options?: BrowserCallOptions): Promise<BrowserContentInterface>
	/**
	 * Resolves when the main document body’s `innerText` contains `text`, or lacks it with `absent`; rejects with a `BrowserError` coded
	 * `TIMEOUT` at the deadline, and with `signal.reason` on abort.
	 */
	wait(text: string, options?: BrowserWaitOptions): Promise<void>
}

/**
 * Describes the options every asynchronous page, frame, handle, and worker call accepts.
 *
 * @remarks
 * - `timeout` — ms before this one call fails, overriding the client-wide default
 * - `signal` — aborts this one call; the promise rejects with `signal.reason`
 */
export interface BrowserCallOptions {
	readonly timeout?: number
	readonly signal?: AbortSignal
}

/** Transliterates the WebMCP protocol's `Annotation` type, retaining its wire spelling. */
export interface BrowserToolAnnotation {
	readonly readOnly?: boolean
	readonly untrustedContent?: boolean
	readonly consequential?: boolean
	readonly debugging?: boolean
	readonly autosubmit?: boolean
}

/** Describes a registered WebMCP tool and its owning document. */
export interface BrowserTool {
	readonly name: string
	readonly description: string
	readonly schema: Readonly<Record<string, unknown>> | undefined
	readonly annotation: BrowserToolAnnotation
	readonly frame: string
	readonly node: number | undefined
}

/** Identifies a removed WebMCP tool by document and name. */
export interface BrowserToolRemoval {
	readonly frame: string
	readonly name: string
}

/** Describes a WebMCP invocation observed on the protocol. */
export interface BrowserInvocation {
	readonly id: string
	readonly tool: string
	readonly frame: string
	readonly input: string
}

/** Carries a terminal WebMCP status and its untrusted output or error. */
export interface BrowserInvocationResult {
	readonly id: string
	readonly status: string
	readonly output: unknown
	readonly error: string | undefined
}

/** Maps registry changes and observed WebMCP invocation events. */
export type BrowserRegistryEventMap = {
	readonly change: readonly []
	readonly invoke: readonly [invocation: BrowserInvocation]
	readonly respond: readonly [result: BrowserInvocationResult]
}

/**
 * Configures the registry a page constructs over its CDP session, with its listeners.
 *
 * @remarks
 * - `client` — the CDP client the page drives
 * - `session` — the page's own CDP session id
 * - `frames` — maps each out-of-process frame's CDP session id to its frame id, live as the page
 *   attaches and detaches frames. Default: empty
 */
export interface BrowserRegistryOptions {
	readonly on?: EmitterHooks<BrowserRegistryEventMap>
	readonly error?: EmitterErrorHandler
	readonly client: CDPClientInterface
	readonly session: string
	readonly frames?: ReadonlyMap<string, string>
}

/** Mirrors the experimental WebMCP protocol domain for a page. */
export interface BrowserRegistryInterface {
	readonly emitter: EmitterInterface<BrowserRegistryEventMap>
	/** Enables observation; returns `false` only when the protocol domain is absent. */
	start(options?: BrowserCallOptions): Promise<boolean>
	/** Finds a tool; an omitted frame prefers the main document, then registration order. */
	tool(name: string, frame?: string): BrowserTool | undefined
	/** Returns every registered tool, including shadowed frame registrations. */
	tools(): readonly BrowserTool[]
	/** Projects tools as untrusted executable tools, omitting optional-purpose schemas. */
	adopt(): Promise<readonly ToolInterface[]>
	/** Invokes a tool and awaits its terminal event; rejects on abort, invalidation, or timeout. */
	execute(
		tool: BrowserTool,
		input: Readonly<Record<string, unknown>>,
		options?: BrowserCallOptions,
	): Promise<BrowserInvocationResult>
	/** Disables every enabled session, unsubscribes, and rejects pending invocations. */
	destroy(): Promise<void>
}

// === Browser toolset

/**
 * Names a tool the browser toolset reserves: the generic tools, the staged `dialog`, the
 * opt-in `switch`, and the journey tools `record`, `save`, `journeys`, `edit`,
 * `replay`, `forget`, and `capture`, which a toolset constructed with `journeys` reserves.
 */
export type BrowserToolName =
	| 'read'
	| 'click'
	| 'type'
	| 'press'
	| 'navigate'
	| 'wait'
	| 'dialog'
	| 'switch'
	| 'record'
	| 'save'
	| 'journeys'
	| 'edit'
	| 'replay'
	| 'forget'
	| 'capture'

/**
 * Names why a toolset declined a page tool.
 *
 * @remarks
 * - `reserved` — the name is one of the toolset's own tool names
 * - `held` — the manager holds the name under a tool the toolset did not add
 * - `pattern` — the name falls outside `BROWSER_TOOL_NAME_PATTERN`
 * - `schema` — the page's input schema declares `purpose` as optional
 * - `debugging` — the page marks the tool for developers
 */
export type BrowserToolsetReason = 'reserved' | 'held' | 'pattern' | 'schema' | 'debugging'

/** Maps the signal a tool source emits when its page's tools change. */
export type BrowserToolSourceEventMap = { readonly change: readonly [] }

/**
 * Supplies page-registered tools to a toolset through a contract free of protocol types.
 *
 * @remarks
 * - `emitter` — emits `change` when the page's tools change
 * - `adopt` — projects the current tools as executable tools
 * - `tools` — the census of registered tools; a toolset decides the `schema` and `debugging`
 *   skips from it, and applies only the name checks to a source that omits it
 *
 * `BrowserRegistry` satisfies this contract with its census; `@orkestrel/mcp`'s
 * `ModelContextInterface` satisfies it without one.
 */
export interface BrowserToolSourceInterface {
	readonly emitter: EmitterInterface<BrowserToolSourceEventMap>
	/** Projects the page's current tools as executable tools. */
	adopt(): Promise<readonly ToolInterface[]>
	/**
	 * Lists the registered tools, from which a toolset decides the `schema` and `debugging` skips.
	 */
	tools?(): readonly BrowserTool[]
}

/**
 * Maps the events a toolset emits.
 *
 * @remarks
 * - `adopt` — a page tool was added to the manager
 * - `skip` — a page tool was declined, with the reason
 * - `select` — the toolset's current view changed
 * - `action` — the toolset performed an action, carrying what became of it
 * - `hold` — a replay of the named journey took the toolset
 * - `release` — the hold of the named journey ended
 */
export type BrowserToolsetEventMap = {
	readonly adopt: readonly [tool: ToolInterface]
	readonly skip: readonly [name: string, reason: BrowserToolsetReason]
	readonly select: readonly [view: BrowserViewInterface]
	readonly action: readonly [action: BrowserAction]
	readonly hold: readonly [name: string]
	readonly release: readonly [name: string]
}

/**
 * Configures a browser toolset.
 *
 * @remarks
 * - `notes` — supplies host notices before the result is budgeted
 * - `on` — initial event listeners
 * - `error` — observer error handler
 * - `tools` — the manager the toolset fills. Default: a manager the toolset creates
 * - `source` — fixed page-tool source. Default: the view's registry when `isBrowserPage` holds;
 *   the toolset starts that registry and follows the current page; no source for other views
 * - `context` — context whose pages `read` lists and `switch` selects; requires a page view
 * - `limit` — the most characters of a complete result or error message, including its footer, a positive
 *   integer. Default: `BROWSER_TOOL_LIMIT`
 * - `schemes` — the URL schemes `navigate` accepts, each with its colon. Default:
 *   `BROWSER_SCHEMES`
 * - `journeys` — the stores behind the journey tools, which the toolset registers and reserves
 *   through a journey toolset it constructs; omitting it leaves the journey tools unadvertised
 *
 * The caller owns the view and releases it after the toolset is destroyed.
 */
export interface BrowserToolsetOptions {
	/** Supplies and consumes host notices before the complete result is budgeted. */
	readonly notes?: () => string
	readonly on?: EmitterHooks<BrowserToolsetEventMap>
	readonly error?: EmitterErrorHandler
	readonly tools?: ToolManagerInterface
	readonly source?: BrowserToolSourceInterface
	readonly context?: BrowserContextInterface
	readonly limit?: number
	readonly schemes?: readonly string[]
	readonly journeys?: BrowserJourneyOptions
}

/**
 * Retains the popups announced while one action holds a popup record, with their openers.
 *
 * @remarks
 * - `entries` — each announced popup paired with its opener, in announcement order
 */
export interface BrowserPopupArrivalsInterface {
	readonly entries: ReadonlyArray<
		readonly [opener: BrowserPageInterface, popup: BrowserPageInterface]
	>
	/** Retains one announced popup with its opener. */
	admit(opener: BrowserPageInterface, popup: BrowserPageInterface): void
}

/**
 * Configures one step a toolset follows.
 *
 * @remarks
 * - `caller` — the hold token the step's calls carry as `context.caller`, so the step runs under
 *   a replay's hold
 * - `secret` — if `true`, a `type` step's text is a secret its action and receipt withhold; if
 *   `false` or omitted, the text is plain
 */
export interface BrowserFollowOptions extends BrowserCallOptions {
	readonly caller?: string
	readonly secret?: boolean
}

/**
 * Describes one open tab of a toolset's context, which the `read` header lists.
 *
 * @remarks
 * - `id` — `t` followed by the tab's one-based position in the context, which `switch` takes
 * - `title` and `url` — the tab's document title, empty when the title does not answer, and its
 *   address
 * - `current` — if `true`, the tab holds the toolset's view; if `false`, another tab
 */
export interface BrowserTab extends BrowserJourneyTab {
	readonly id: string
	readonly current: boolean
}

/**
 * Publishes the browser vocabulary as tools over one current view and adopts the page's own
 * tools beside them.
 *
 * @remarks
 * - `emitter` — emits `adopt`, `skip`, `select`, `action`, `hold`, and `release`
 * - `tools` — the manager the toolset fills, with execution through the `execute` boundary
 * - `native` — the generic tools alone, which a consumer publishes to a built-in agent: the
 *   `read`, `click`, `type`, `press`, `navigate`, and `wait` for a page-backed
 *   toolset, and `read`, `click`, `type`, and `wait` for a view-backed one
 * - `view` — the view the tools act on
 */
export interface BrowserToolsetInterface {
	/** Describes a missing reference using its last shown role and name, or the unknown-reference refusal.
	 * @param reference - Canonical element reference
	 * @returns The refusal text
	 */
	describe(reference: string): string
	/** Redacts registered secrets from unnumbered text before composing a result.
	 * @param text - Unbounded, unnumbered text
	 * @returns Text with registered secrets removed
	 */
	redact(text: string): string
	/** Renders a fresh page window, including pending move notes, within the requested limit.
	 * @remarks
	 * A unique link with the same role, accessible name, and resolved href in consecutive documents
	 * of one tab keeps its reference. A successful action still resets the accepted set; carried
	 * references are accepted again when its result lists them.
	 * @param options - Inclusive range, search, cancellation, and character room
	 * @returns Numbered lines with an exact continuation footer
	 */
	read(options?: BrowserToolsetReadOptions): Promise<string>
	readonly emitter: EmitterInterface<BrowserToolsetEventMap>
	readonly tools: ToolManagerInterface
	readonly native: readonly ToolInterface[]
	readonly view: BrowserViewInterface
	/** Reports the whole-result character limit, including a result or error footer. */
	readonly limit: number
	/** Names the acquired hold, or returns undefined while no hold owns the toolset. */
	readonly held: string | undefined
	/** Performs a tool call and returns its structured action when a handler ran. */
	execute(call: ToolCall, context?: ToolContext): Promise<BrowserToolsetResult>
	/**
	 * Performs one recorded step on the current view through `execute` and returns its action.
	 *
	 * @remarks
	 * A `click` or `type` step with a target resolves the one element of the current view that
	 * carries the target's role and exact accessible name, and sends its reference as `ref`; a stored
	 * `reference` and `css` are evidence only. A `switch` step on a toolset with `context` resolves
	 * the one tab `tabs()` lists with the step's URL and title, and sends the tab's id as `tab`.
	 * Every other step sends its arguments unchanged, a page tool's included. A missing target or
	 * tab refuses with `JOURNEY_TARGET`, several refuse with `JOURNEY_AMBIGUOUS`, and
	 * a target name that binds a parameter refuses with `JOURNEY_INPUT`, each naming the
	 * step before any input. An action that is `done`, or `interrupted` by a dialog a following
	 * `dialog` step answers, returns; any other outcome, and a navigation that stopped at
	 * `requested` or `committed`, throws a `BrowserStepError` whose `action` is the performed
	 * action. A call the manager refuses before any handler throws a `BrowserError` with no action.
	 */
	follow(
		id: string,
		step: BrowserJourneyStepInput,
		options?: BrowserFollowOptions,
	): Promise<BrowserAction>
	/**
	 * Lists the open tabs of the toolset's context in the order the `read` header lists them.
	 *
	 * @remarks
	 * A tab whose title does not answer within `BROWSER_TOOL_TIMEOUT_MS` lists an empty title, and a
	 * toolset without `context` lists none. Rejects with `the browser session ended` after
	 * `destroy()`, with the signal's reason when `options.signal` aborts, and with
	 * `TOOLSET_DIALOG` while a dialog is open on the current tab.
	 */
	tabs(options?: BrowserCallOptions): Promise<readonly BrowserTab[]>
	/**
	 * Takes a queue turn and reserves action admission from the call for the returned caller token.
	 *
	 * @remarks
	 * An action without the token that arrives after the call is refused with `TOOLSET_BUSY`
	 * and `The toolset is replaying NAME until it finishes; call read.`, while waiting and while held;
	 * the actions admitted before the call complete first; a wait that aborts or fails releases the
	 * pending reservation.
	 * A second hold waits for earlier holds to release and honours its signal while waiting.
	 * An open dialog or an input left pending by an earlier receipt refuses with
	 * `TOOLSET_DIALOG` before admission is reserved. A dialog that opens while the
	 * queue drains also refuses the hold, leaving its answer admissible.
	 */
	hold(name: string, options?: BrowserCallOptions): Promise<BrowserHoldInterface>
	/**
	 * Adds the tools, follows the view, and adopts the page's tools; concurrent calls share one
	 * startup. Rejects with a coded `BrowserError` and adds nothing when the manager holds a
	 * reserved name under a tool the toolset did not add, and rejects with
	 * `the browser session ended` when `destroy()` runs before startup finishes.
	 */
	start(options?: BrowserCallOptions): Promise<void>
	/**
	 * Stops following the view, rejects queued actions, and removes every tool the toolset added
	 * that the manager still holds. The caller retains ownership of the view. A second call
	 * returns the first call's promise.
	 */
	destroy(): Promise<void>
}

/**
 * Describes one tool receipt before rendering.
 *
 * @remarks
 * - `action` — what the tool did, without a closing period, such as `Clicked button "Save" [ref=e4]`;
 *   empty when the tool did nothing the receipt names
 * - `status` — a clause joined to the action with a semicolon, such as
 *   `the page is still loading URL`
 * - `dialog` — the dialog that interrupted the tool
 * - `view` — the fresh view that follows the receipt line
 * - `trusted` — if `false`, the receipt line ends with ` (untrusted event)`, which a click or type
 *   over a DOM view reports; if `true` or omitted, the line carries no marker
 */
export interface BrowserReceipt {
	readonly action: string
	readonly status?: string
	readonly dialog?: { readonly category: BrowserDialogCategory; readonly message: string }
	readonly view?: string
	readonly trusted?: boolean
}

/**
 * Describes serializable frame metadata decoded from CDP `Page.getFrameTree`.
 *
 * @remarks
 * - `id` — the frame's CDP frame id
 * - `parent` — the parent frame's id, undefined for the main frame
 * - `name` — the frame's `name`/`id` HTML attribute, undefined when not set
 * - `url` — the frame's current URL
 */
export interface BrowserFrameInfo {
	readonly id: string
	readonly parent: string | undefined
	readonly name: string | undefined
	readonly url: string
}

/**
 * Provides the operations shared by a top-level page and an iframe document.
 *
 * @remarks
 * - `id` — CDP frame id
 * - `parent` — parent frame id, undefined for the main frame
 * - `name` — frame `name`/`id`, undefined when absent
 * - `url` — current frame URL
 * - `title` — resolve the document title
 * - `read` — capture the document URL, title, and HTML as a reading
 * - `evaluate` — execute a JavaScript expression in the page context
 * - `wait` — wait for an element state
 * - `send` — issue a raw CDP method in the frame's current target session, with an optional per-call timeout
 */
export interface BrowserFrameInterface {
	readonly id: string
	readonly parent: string | undefined
	readonly name: string | undefined
	readonly url: string
	/** Resolves the frame document title. */
	title(options?: BrowserCallOptions): Promise<string>
	/**
	 * Captures the document URL, title, and rendered HTML in one size-guarded evaluation in the frame's
	 * isolated world and returns them as a reading whose `stale` flag tracks later navigations.
	 * The owning page supplies the navigation counter. {@link BrowserContentInput} defines
	 * the rendered markup.
	 */
	read(options?: BrowserCallOptions): Promise<BrowserContentInterface>
	/** Evaluates an expression in the frame execution world under the result-size guard. */
	evaluate(expression: string, options?: BrowserCallOptions): Promise<unknown>
	/**
	 * Evaluates an expression by reference and returns a disposable remote object handle.
	 */
	handle(expression: string, options?: BrowserCallOptions): Promise<BrowserHandleInterface>
	/**
	 * Issues a raw CDP method in the frame's current target session, with a trailing
	 * `BrowserCallOptions` carrying a per-call `timeout` overriding the client-wide default and a
	 * `signal` that aborts the call.
	 */
	send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		options?: BrowserCallOptions,
	): Promise<unknown>
	/** Subscribes to a CDP event in the frame's current target session. */
	subscribe(method: string, handler: CDPHandler): Promise<void>
	/** Removes a frame-session CDP event subscription. */
	unsubscribe(method: string, handler: CDPHandler): Promise<void>
}

/**
 * Configures one frame evaluated through its own CDP execution world.
 *
 * @remarks
 * - `session` — the CDP session that owns the frame, or a function that resolves it per call
 * - `id` — the CDP frame id
 * - `url` — the frame's URL, or the cell the owning page keeps it in
 * - `parent` — the parent frame id; omission marks the main frame
 * - `name` — the frame's `name` or `id` attribute
 * - `isolated` — if `true`, evaluates in an isolated world; if `false`, in the main world.
 *   Default: `true`
 * - `epoch` — reads the frame's navigation counter, so a reading turns stale after a later
 *   navigation
 * - `world` — resolves the cached isolated-world context the owning page shares across reads
 * - `assert` — throws the page's closed error when the owning page is closed
 */
export interface BrowserFrameOptions {
	readonly session: string | BrowserSessionFunction
	readonly id: string
	readonly url:
		| string
		| {
				readonly get: () => string
				readonly set: (url: string) => void
		  }
	readonly parent?: string
	readonly name?: string
	readonly isolated?: boolean
	readonly epoch?: BrowserEpochFunction
	readonly world?: (session: string, options?: BrowserCallOptions) => Promise<number>
	readonly assert?: () => void
}

// === Browser snapshot

/** Represents a rectangle in CSS pixels: x, y, width, height. */
export type BrowserRect = readonly [x: number, y: number, width: number, height: number]

/** Describes layout data associated with one captured DOM node. */
export interface BrowserLayout {
	readonly bounds: BrowserRect | undefined
	readonly styles: Readonly<Record<string, string>>
	readonly text: string | undefined
	readonly paint: number | undefined
	readonly offset: BrowserRect | undefined
	readonly scroll: BrowserRect | undefined
	readonly client: BrowserRect | undefined
}

/**
 * Represents one serializable DOM node decoded from a CDP DOM snapshot.
 *
 * @remarks
 * `category` mirrors the DOM `nodeType` value — `1` for an element, `3` for
 * text, `9` for a document, and the rest of the DOM node categories.
 */
export interface BrowserNode {
	readonly document: number
	readonly frame: string
	readonly index: number
	readonly id: number | undefined
	readonly parent: number | undefined
	readonly category: number
	readonly name: string
	readonly value: string
	readonly attributes: Readonly<Record<string, string>>
	readonly text: string | undefined
	readonly input: string | undefined
	readonly checked: boolean | undefined
	readonly selected: boolean | undefined
	readonly clickable: boolean | undefined
	readonly shadow: string | undefined
	readonly content: number | undefined
	readonly pseudo: string | undefined
	readonly source: string | undefined
	readonly origin: string | undefined
	readonly layout: BrowserLayout | undefined
}

/** Represents one document captured in a CDP DOM snapshot. */
export interface BrowserDocument {
	readonly index: number
	readonly frame: string
	readonly url: string
	readonly title: string
	readonly nodes: readonly BrowserNode[]
	readonly scroll: readonly [x: number | undefined, y: number | undefined]
	readonly width: number | undefined
	readonly height: number | undefined
}

/** Names the undecoded tables supplied by a CDP snapshot response. */
export interface BrowserSnapshotTables {
	readonly strings: readonly unknown[]
	readonly documents: readonly unknown[]
}

/**
 * Describes the serializable input for a navigable browser snapshot — the form a
 * `BrowserSnapshot` is built from and serializes back to.
 */
export interface BrowserSnapshotInput {
	readonly documents: readonly BrowserDocument[]
	readonly styles: readonly string[]
}

/**
 * Describes the options for traversing a browser snapshot.
 *
 * @remarks
 * - `root` — optional subtree root, included in the walk
 */
export interface BrowserTraversalOptions {
	readonly root?: BrowserNode
}

/** Names a structural sibling relationship relative to a browser node. */
export type BrowserSiblingRelation = 'preceding' | 'following'

/**
 * Represents a navigable, serializable snapshot of every document attached to a page,
 * extending `BrowserSnapshotInput` with walking, structural relationships, search, and path
 * derivation over plain `BrowserNode` values.
 */
export interface BrowserSnapshotInterface extends BrowserSnapshotInput {
	/**
	 * Traverses the whole capture, or one subtree when `root` is given and yielded first, in
	 * depth-first order. Visits each node exactly once.
	 */
	depth(options?: BrowserTraversalOptions): Generator<BrowserNode, void, unknown>
	/** Traverses the capture or a subtree breadth-first, yielding its root first. */
	breadth(options?: BrowserTraversalOptions): Generator<BrowserNode, void, unknown>
	/** Traverses one node's subtree in depth-first order, excluding the node itself. */
	descendants(node: BrowserNode): Generator<BrowserNode, void, unknown>
	/** Resolves the captured document a node belongs to. */
	document(node: BrowserNode): BrowserDocument | undefined
	/**
	 * Returns the direct children of a node, entering a linked iframe's content document.
	 */
	children(node: BrowserNode): readonly BrowserNode[]
	/**
	 * Returns the structural parent of a node, crossing a document boundary to the owning
	 * iframe.
	 */
	parent(node: BrowserNode): BrowserNode | undefined
	/**
	 * Returns the structural siblings of a node; `'preceding'` or `'following'` narrows to one
	 * side, and omitting the relation returns every sibling but the node itself.
	 */
	siblings(node: BrowserNode, relation?: BrowserSiblingRelation): readonly BrowserNode[]
	/**
	 * Returns the ancestors of a node, nearest first, across document and iframe boundaries.
	 */
	ancestors(node: BrowserNode): readonly BrowserNode[]
	/**
	 * Returns the nearest common ancestor of two nodes, counting each node as its own
	 * candidate.
	 */
	common(first: BrowserNode, second: BrowserNode): BrowserNode | undefined
	/**
	 * Returns the structural edge count between two nodes, or `undefined` when they share no
	 * ancestor.
	 */
	distance(first: BrowserNode, second: BrowserNode): number | undefined
	/** Returns the first node matching a `BrowserNodeQuery` or a `BrowserNodePredicate`. */
	find(query: BrowserNodeQuery | BrowserNodePredicate): BrowserNode | undefined
	/**
	 * Returns every matching node, bounded by an optional `limit`; a negative or fractional
	 * limit throws a coded `BrowserError`.
	 */
	filter(query: BrowserNodeQuery | BrowserNodePredicate, limit?: number): readonly BrowserNode[]
	/**
	 * Returns the nearest match from a node through its ancestors, testing the node first.
	 */
	closest(
		node: BrowserNode,
		query: BrowserNodeQuery | BrowserNodePredicate,
	): BrowserNode | undefined
	/** Returns a deterministic frame-qualified structural path for one node. */
	path(node: BrowserNode): string
}

/**
 * Describes the options configuring capture through {@link BrowserPageInterface} `snapshot()`.
 * The snapshot entity's creation input is {@link BrowserSnapshotInput}.
 *
 * @remarks
 * - `styles` — computed CSS property names to capture
 * - `paint` — include global paint order
 * - `rects` — include offset, scroll, and client rectangles
 * - `limit` — maximum decoded node count
 */
export interface BrowserSnapshotOptions {
	readonly styles?: readonly string[]
	readonly paint?: boolean
	readonly rects?: boolean
	readonly limit?: number
}

/** Names the predicate form accepted by {@link BrowserSnapshotInterface} find, filter, and closest methods. */
export type BrowserNodePredicate = (node: BrowserNode) => boolean

/**
 * Describes a declarative browser-node matcher used by {@link matchesBrowserNode}.
 *
 * @remarks
 * Every supplied field must match. `name` is case-insensitive, `text`
 * searches layout text and node value, and `attributes` requires every
 * supplied name/value pair.
 */
export interface BrowserNodeQuery {
	readonly name?: string
	readonly text?: string
	readonly attributes?: Readonly<Record<string, string>>
	readonly frame?: string
	readonly visible?: boolean
	readonly clickable?: boolean
}

// === Browser page

/**
 * Abstracts a single top-level browser page, extending `BrowserFrameInterface` with
 * navigation, screenshots, frame discovery, DOM snapshots, a journey recorder, and target teardown.
 *
 * @remarks
 * Inherits every {@link BrowserFrameInterface} document operation for the
 * main frame.
 *
 * - `closed` — true after `close()` is called
 * - `popups` — opens the record that settles the popups an input opens
 * - `navigate` — go to a URL and wait for the specified load condition
 * - `screenshot` — capture a PNG or JPEG image of the page
 * - `frame` — look up a frame by name or URL in the page's flattened frame tree
 * - `frames` — list the page's flattened frame tree, main frame first
 * - `snapshot` — capture every attached document as serializable DOM data
 * - `recorder` — the stable page recorder; call `start()` to begin recording
 * - `destroy` — release local resources and detach from the target
 * - `close` — close the remote target and release local resources
 */
export interface BrowserPageInterface
	extends BrowserFrameInterface, BrowserViewInterface<BrowserPageElementInterface> {
	readonly elements: BrowserElementManagerInterface<BrowserPageElementInterface>
	readonly trusted: true
	readonly keyboard: BrowserKeyboardInterface
	readonly mouse: BrowserMouseInterface
	readonly touch: BrowserTouchInterface
	/** Waits for text in the main document body’s `innerText`, or its absence with `absent`, rejecting at the deadline or on abort. */
	wait(text: string, options?: BrowserWaitOptions): Promise<void>
	readonly emitter: EmitterInterface<BrowserPageEventMap>
	readonly registry: BrowserRegistryInterface
	readonly network: BrowserNetworkManagerInterface
	readonly navigation: BrowserNavigationManagerInterface
	readonly popups: BrowserPopupManagerInterface
	readonly scripts: BrowserScriptManagerInterface
	readonly accessibility: BrowserAccessibilityInterface
	readonly diagnostics: BrowserDiagnosticsInterface
	readonly clock: BrowserClockInterface
	readonly opener: BrowserPageInterface | undefined
	readonly target: string
	readonly closed: boolean
	/**
	 * Goes to a URL, waits for the requested load condition, and returns the final URL with
	 * its response correlation.
	 */
	navigate(url: string, options?: BrowserNavigationOptions): Promise<BrowserNavigationResult>
	/** Reloads the page and returns the final URL with its response correlation. */
	reload(options?: BrowserNavigationOptions): Promise<BrowserNavigationResult>
	/**
	 * Navigates to the previous history entry, or returns the unchanged URL when none exists.
	 */
	back(options?: BrowserNavigationOptions): Promise<BrowserNavigationResult>
	/**
	 * Navigates to the next history entry, or returns the unchanged URL when none exists.
	 */
	forward(options?: BrowserNavigationOptions): Promise<BrowserNavigationResult>
	/**
	 * Captures PNG or JPEG bytes, optionally full-page and persisted through an injected
	 * writer.
	 */
	screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>
	/** Prints the page to PDF bytes, optionally persisted through the injected writer. */
	pdf(options?: BrowserPDFOptions): Promise<BrowserPDFResult>
	/** Looks up a first-class frame by name or URL. */
	frame(name: string): Promise<BrowserFrameInterface | undefined>
	/** Decodes the flattened frame tree, main frame first. */
	frames(): Promise<readonly BrowserFrameInterface[]>
	/**
	 * Captures and decodes every attached document, shadow root, template content, layout box,
	 * and requested computed style.
	 */
	snapshot(options?: BrowserSnapshotOptions): Promise<BrowserSnapshotInterface>
	/** Returns the page recorder; call start() to begin capturing gestures. */
	readonly recorder: BrowserRecorderInterface
	/** Releases local resources and detaches without closing the remote target. */
	destroy(): Promise<void>
	/** Closes the remote target and releases its resources. */
	close(): Promise<void>
}

/**
 * Supplies one page's attached target and the wiring its owning context or opener provides.
 *
 * @remarks
 * - `on` — initial event listeners wired at construction
 * - `error` — observer error handler forwarded to the emitter
 * - `target` — the CDP target id
 * - `session` — the CDP session attached to the target
 * - `frame` — the main frame id. Default: `target`
 * - `context` — the remote browser context id; omission addresses the default context
 * - `opener` — the page that opened this page as a popup
 * - `writer` — persists the captures, archives, and downloads a `path` names
 * - `url` — the page's URL at construction. Default: `about:blank`
 * - `reference` — names each element reference the page issues; supplying it enrolls the page
 *   in target discovery. Default: a counter the page owns
 * - `ready` — settles when the owning context finished the page's setup. Default: settled
 */
export interface BrowserPageInput {
	readonly on?: EmitterHooks<BrowserPageEventMap>
	readonly error?: EmitterErrorHandler
	readonly target: string
	readonly session: string
	readonly frame?: string
	readonly context?: string
	readonly opener?: BrowserPageInterface
	readonly writer?: BrowserWriterInterface
	readonly url?: string
	readonly reference?: BrowserReferenceFunction
	readonly ready?: Promise<void>
}

// === Browser context

/**
 * Represents an isolated browser session over a CDP browser context.
 *
 * @remarks
 * Follows the manager accessor pattern:
 * - `page(index?)` → one page by index or the first page
 * - `pages()` → all pages in creation order
 *
 * - `create` — open a new page in this context
 * - `sync` — synchronize pages from the given CDP targets (server discovers
 *   the targets; core never fetches them itself)
 * - `destroy` — release local pages and detach their sessions
 * - `close` — close remote pages and dispose the remote context
 */
export interface BrowserContextInterface {
	readonly emitter: EmitterInterface<BrowserContextEventMap>
	readonly id: string | undefined
	/** Holds the remote disposal receipt after `close()` attempts disposal; wrapper destruction has none. */
	readonly disposal: BrowserContextDisposal | undefined
	readonly cookies: BrowserCookieManagerInterface
	readonly permissions: BrowserPermissionManagerInterface
	readonly storage: BrowserStorageManagerInterface
	readonly emulation: BrowserEmulationManagerInterface
	/** Returns one page by index, or the first page. */
	page(index?: number): BrowserPageInterface | undefined
	/** Returns every page in creation order. */
	pages(): readonly BrowserPageInterface[]
	/** Opens a page in this context. */
	create(options?: BrowserPageOptions): Promise<BrowserPageInterface>
	/**
	 * Synchronizes pages from the given CDP targets, which the server discovers and core never
	 * fetches. Performs a destructive diff rather than an additive merge: a page whose target
	 * id is missing from `targets` is closed and dropped, and a target that is not yet tracked
	 * is attached and added.
	 */
	sync(targets: readonly CDPTarget[]): Promise<void>
	/**
	 * Releases local pages and detaches their sessions without disposing the remote browser
	 * context.
	 */
	destroy(): Promise<void>
	/**
	 * Closes remote pages, disposes the remote browser context, and releases local resources.
	 */
	close(): Promise<void>
}

/** Records Chromium's disposal acknowledgement or the failure that left disposal unconfirmed. */
export type BrowserContextDisposal =
	| { readonly confirmed: true }
	| { readonly confirmed: false; readonly error: unknown }
