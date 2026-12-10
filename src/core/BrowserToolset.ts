import { BrowserPopupArrivals } from './BrowserPopupArrivals.js'
import type {
	CDPHandler,
	BrowserCaptureResult,
	BrowserOutlineOptions,
	BrowserToolObservation,
	BrowserToolSettlement,
	BrowserToolHandler,
	BrowserAction,
	BrowserFollowOptions,
	BrowserHoldInterface,
	BrowserJourneyStepInput,
	BrowserJourneyTab,
	BrowserJourneyTarget,
	BrowserToolsetResult,
	BrowserCallOptions,
	BrowserContextInterface,
	BrowserDestination,
	BrowserDestinationRelationship,
	BrowserDialogInterface,
	BrowserElementInterface,
	BrowserFrameInterface,
	BrowserNavigationRecordInterface,
	BrowserPageInterface,
	BrowserPopupRecordInterface,
	BrowserOutline,
	BrowserToolsetReadOptions,
	BrowserTab,
	BrowserTool,
	BrowserToolName,
	BrowserToolSourceInterface,
	BrowserToolsetEventMap,
	BrowserToolsetInterface,
	BrowserToolsetOptions,
	BrowserToolsetReason,
	BrowserViewInterface,
} from './types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { OptionFault } from '@orkestrel/contract'
import type {
	ToolCall,
	ToolContext,
	ToolInterface,
	ToolManagerInterface,
	ToolResult,
} from '@orkestrel/tool'
import {
	arrayOf,
	cloneJSONRecord,
	defaultOption,
	isArray,
	isBoolean,
	isError,
	isFiniteNumber,
	isFunction,
	isInteger,
	isNumber,
	isObject,
	isRecord,
	isString,
	lazyOption,
	optionFaultToError,
	optionalOption,
	pickDefined,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { BrowserHold } from './BrowserHold.js'
import { BrowserJourneyToolset } from './BrowserJourneyToolset.js'
import { isBrowserPage, isBrowserToolManager } from './validators.js'
import { createTool, createToolManager } from '@orkestrel/tool'
import {
	BROWSER_JOURNEY_TOOL_NAMES,
	BROWSER_OBSERVATION_TOOL_NAMES,
	BROWSER_SCHEMES,
	BROWSER_TOOL_CAPTURE_MS,
	BROWSER_TOOL_CHANGED_NOTE,
	BROWSER_TOOL_COPY,
	BROWSER_TOOL_CUT_FOOTER,
	BROWSER_TOOL_DEADLINE_NOTE,
	BROWSER_TOOL_HANDLED_STATUS,
	BROWSER_TOOL_UNCHANGED_STATUS,
	BROWSER_TOOL_LIMIT,
	BROWSER_TOOL_NAMES,
	BROWSER_TOOL_PENDING_NOTE,
	BROWSER_TOOL_NAME_PATTERN,
	BROWSER_TOOL_TIMEOUT_LIMIT_MS,
	BROWSER_TOOL_TIMEOUT_MS,
	BROWSER_TYPED_ROLES,
} from './constants.js'
import { BrowserError, BrowserStepError, isBrowserError } from './errors.js'
import { parseBrowserToolInteger } from './parsers.js'
import {
	compileSubmitObserverExpression,
	compileSubmitReadExpression,
	compileSubmitWaitExpression,
	compileSubmitReleaseExpression,
} from './compilers.js'
import {
	boundBrowserText,
	redactBrowserText,
	deriveBrowserToolSchema,
	renderBrowserPassage,
	renderBrowserReceiptWindow,
	renderBrowserLine,
	findBrowserText,
	validateBrowserLines,
	normalizeBrowserKey,
	readBrowserToolString,
	renderBrowserElement,
	renderBrowserReceipt,
	renderBrowserToolOutput,
	requireBrowserReference,
	validateBrowserToolArguments,
	describeBrowserRefusal,
} from './helpers.js'

/**
 * Publishes the browser vocabulary as `@orkestrel/tool` tools over one view and adopts the
 * view's own tools beside them.
 *
 * @remarks
 * Every toolset advertises `read`, `click`, `type`, and `wait`, which need only the
 * `BrowserViewInterface` it is constructed over. When `isBrowserPage(view)` holds it also advertises `press`
 * and `navigate`, stages the `dialog` tool while a dialog is open on the current page, follows a
 * popup the current page opens and returns to the opener when the popup closes, and adopts
 * `page.registry` by default; with `options.context` as well it advertises `switch` and lists tabs in each window.
 * With `options.journeys` the constructor constructs a `BrowserJourneyToolset`, which adds
 * `record`, `save`, `journeys`, `edit`, and `replay` to the manager and reserves those names, and
 * `destroy()` destroys it first. The result that carries the view after a move names the move.
 *
 * Every tool, the page tools included, runs through one boundary. The boundary refuses with
 * `the browser session ended` after `destroy()`, refuses an aborted signal before the tool runs,
 * refuses every tool but `dialog` while a dialog is open, forwards `ToolContext.signal` into every
 * protocol call, refuses a call to a toolset tool that carries a parameter the tool does not
 * advertise, and bounds every complete result and thrown message, including its footer, by
 * the smaller of the configured limit and 4,000 UTF-16 units. Every read and action window
 * recaptures numbered accessibility lines. Inclusive ranges use required tool parameter
 * `from` and optional `to`; search scores text spans and opens near the first best match.
 * Wrapping precedes numbering, and every continuation names the next complete line. An
 * unchanged page keeps its addresses; a changed read includes a change note, even from line 1.
 * A trailing heading opens the next window unless it is the only row or ends the page.
 * A partial-view line follows the page header when rows remain after the window. A search
 * missing its range reports the first page-wide best match only when that line carries an
 * element reference, without moving that window; otherwise it keeps the plain miss.
 * An unquoted miss appears immediately before the footer, with its space reserved before
 * fitting rows. Quoted best matches and in-range hits remain under the header.
 * A `press` receipt names the referenced element that has focus after the key. A page tool's
 * error message and JSON output reach the toolset already cut at `BROWSER_REGISTRY_OUTPUT_LIMIT`
 * (4 096) by the registry, so a `limit` over that shows at most 4 096 characters of either; a page
 * tool's text output reaches the boundary whole.
 * `wait` with `absent` set to `true` settles when the text is not on the page, and a miss
 * returns the `timeout` outcome as an appearance miss does.
 *
 * `click`, `type`, `press`, `navigate`, and `switch` are actions: one runs at a time, in call
 * order, and holds the queue until its receipt. A queued action whose signal aborts leaves
 * without sending anything. An action whose receipt returned while its command was still
 * pending, because a dialog opened or a navigation was requested, is awaited by the next action.
 * Every pending step is raced against the page's `dialog` event, so a dialog returns the receipt
 * that names it while the blocked command settles later without a second receipt. Before `click`
 * sends its input and before `type` edits the control, the action opens the page's navigation
 * record for the element's frame, and `press` opens one for the main frame. `click`, `type` with
 * `submit`, and `press` of Enter open the page's popup record beside it: after the navigation
 * settles, the receipt waits under the same deadline for the popups the record's reports name,
 * moves the view to the first one still open with the note `The view moved to a new tab: URL.`,
 * and records that popup's URL and title as the action's `tab`, so the receipt carries the popup's
 * view. A popup the current page announces outside such an action, or during one that did not
 * move to it, moves the view when the page announces it or when the action ends. Before the
 * navigation record opens, `click` and `type` with `submit` install a `submit` observer in the
 * isolated world of the element's document, and `press` in every document one `page.frames()`
 * call lists; an action whose input
 * document cannot be observed is refused with `TOOLSET_OBSERVE` before any input, and a
 * document `press` did not list is not observed. A navigation that starts in the input's frame or
 * an ancestor before the input settles is followed; when the input settles first, each observed
 * submission that kept its default action names its destination frame, and the receipt waits for
 * the navigation the record selects to commit and load under the receipt's deadline; a submission
 * every listener prevented waits for a rendered change, navigation, dialog, abort, or detachment.
 * Change observation starts in capture-phase submit before application handlers. Reading its
 * state preserves it, and every exit releases it. Hidden and bookkeeping mutations do not count.
 * The status is `BROWSER_TOOL_HANDLED_STATUS` after a change or `BROWSER_TOOL_UNCHANGED_STATUS`
 * at the deadline. The status is `no form received the submission` when `type`
 * with `submit`, or a `press` of Enter that an input a form owns received, recorded none. The
 * page placement's `type` with `submit` ends its action with `and submitted the form` when a read
 * recorded a submission, or when the navigation the receipt settled names `formSubmissionGet` or
 * `formSubmissionPost` as its reason, whatever the read answered, and with `and pressed Enter`
 * otherwise. A receipt that
 * waits for a requested navigation shares one `BROWSER_TOOL_TIMEOUT_MS` deadline between that
 * wait and its view capture, of which `BROWSER_TOOL_CAPTURE_MS` is reserved for the capture. The
 * deadline runs from the moment the receipt starts waiting, after any time the action spent
 * queued and after `navigate`'s own load wait; its timers end with the receipt, and settling the
 * receipt aborts the capture. A capture that the page's change makes stale waits for the page's
 * readiness and reads the view once more inside the same deadline, and reports
 * `BROWSER_TOOL_CHANGED_NOTE` when that read fails too. `type` refuses an element whose role is
 * not in `BROWSER_TYPED_ROLES` before it sends anything, naming the view's text-taking fields,
 * or `click` when there are none. A `click` on an element whose role is in `BROWSER_TYPED_ROLES`
 * adds `; call type with REF to enter text` to its receipt line. A click
 * or type over a view whose `trusted` is `false` ends its receipt line with ` (untrusted event)`.
 *
 * A page tool is skipped, with `skip` emitted, when its name is reserved (`unresolved` included), when the manager holds
 * its name under a tool the toolset did not add (checked again immediately before each addition),
 * when its name falls outside `BROWSER_TOOL_NAME_PATTERN`, when its parameters or, for a source
 * that supplies `tools()`, its selected registration declare `purpose` optional, or when that
 * registration is marked `debugging`. The selected registration is the main frame's, then the
 * earlier one. A page tool whose parameters require nothing advertises a required `purpose`, which
 * is stripped before the tool runs. Every adopted tool is advertised `untrusted`. `destroy()`
 * removes only the tools the manager still holds under the instances the toolset added, never
 * closes or destroys its caller-owned view.
 *
 * @example
 * ```ts
 * import { BrowserToolset } from '@orkestrel/browser'
 *
 * const toolset = new BrowserToolset(page)
 * await toolset.start()
 * const result = await toolset.tools.execute({ id: '1', name: 'read', arguments: { from: 1, search: 'cart' } })
 * await toolset.destroy()
 * ```
 */
export class BrowserToolset implements BrowserToolsetInterface {
	readonly #view: BrowserViewInterface
	readonly #origin: BrowserPageInterface | undefined
	readonly #tools: ToolManagerInterface
	readonly #manager: ToolManagerInterface
	readonly #source: BrowserToolSourceInterface | undefined
	readonly #context: BrowserContextInterface | undefined
	readonly #limit: number
	readonly #schemes: readonly string[]
	readonly #emitter: Emitter<BrowserToolsetEventMap>
	readonly #lifetime = new AbortController()
	readonly #native: readonly ToolInterface[]
	readonly #dialogTool: ToolInterface | undefined
	readonly #contextTools: readonly ToolInterface[]
	readonly #journeys: BrowserJourneyToolset | undefined
	readonly #added = new Set<ToolInterface>()
	readonly #adopted = new Map<string, ToolInterface>()
	readonly #watches = new Map<
		BrowserPageInterface,
		{
			readonly dialog: (dialog: BrowserDialogInterface) => void
			readonly popup: (page: BrowserPageInterface) => void
			readonly close: () => void
			readonly closed: CDPHandler
		}
	>()
	readonly #dialogs = new Map<BrowserPageInterface, BrowserDialogInterface>()
	readonly #handlers = new WeakMap<
		ToolInterface,
		{
			readonly handler: (
				args: Readonly<Record<string, unknown>>,
				context: ToolContext,
			) => Promise<readonly [body: string, footer: string]>
			readonly clause: string
		}
	>()
	readonly #actions = new WeakMap<AbortSignal, Partial<BrowserAction>>()
	readonly #invocations = new WeakMap<
		ToolContext,
		{
			readonly handler: (
				args: Readonly<Record<string, unknown>>,
				context: ToolContext,
			) => Promise<readonly [body: string, footer: string]>
			readonly clause: string
		}
	>()
	#reservation: BrowserHoldInterface | undefined
	readonly #holds = new Map<PromiseWithResolvers<void>, BrowserHoldInterface>()
	readonly #interrupts = new Map<PromiseWithResolvers<never>, string>()
	readonly #notes: string[] = []
	readonly #notices: (() => string) | undefined
	readonly #changeHandler = this.#handleChange.bind(this)
	readonly #removeHandler = this.#handleRemove.bind(this)
	readonly #clearHandler = this.#handleClear.bind(this)
	#page: BrowserPageInterface | undefined
	#following: BrowserToolSourceInterface | undefined
	readonly #secrets = new Set<string>()
	readonly #projections = new WeakMap<BrowserViewInterface, string>()
	readonly #descriptions = new Map<string, Pick<BrowserElementInterface, 'role' | 'name'>>()
	#tail: Promise<void> = Promise.resolve()
	readonly #pending = new Set<Promise<void>>()
	// Numbers each action, so the observer it installs answers only its own read and removal.
	#sequence = 0
	#navigating: BrowserPageInterface | undefined
	readonly #arrivals = new Set<BrowserPopupArrivals>()
	#generation = 0
	#started = false
	#starting: Promise<void> | undefined
	#destroying: Promise<void> | undefined

	constructor(view: BrowserViewInterface, options?: BrowserToolsetOptions) {
		const page = isBrowserPage(view) ? view : undefined
		const resolved = resolveOptions(
			options,
			{
				notes: optionalOption(isFunction),
				on: optionalOption(isObject),
				error: optionalOption(isFunction),
				tools: lazyOption(isBrowserToolManager, createToolManager),
				source: optionalOption(isObject),
				context: optionalOption(isObject),
				limit: defaultOption(isInteger, BROWSER_TOOL_LIMIT),
				schemes: defaultOption(arrayOf(isString), BROWSER_SCHEMES),
				journeys: optionalOption(isObject),
			},
			{
				door: 'BrowserToolset',
				refuse: this.#refuseOption.bind(this),
				check: this.#checkOptions.bind(this),
			},
		)
		const limit = resolved.limit
		if (options?.context !== undefined && page === undefined) {
			throw new BrowserError('TOOLSET_CONTEXT', 'Browser toolset context requires a page')
		}
		this.#view = view
		this.#notices = options?.notes
		this.#origin = page
		this.#page = page
		this.#tools = resolved.tools
		this.#manager = new Proxy(this.#tools, { get: this.#readManager.bind(this) })
		this.#source = options?.source
		this.#context = options?.context
		this.#limit = Math.min(limit, BROWSER_TOOL_LIMIT)
		this.#schemes = resolved.schemes
		// The resolver validated each hook's kind; the typed originals feed the emitter.
		this.#emitter = new Emitter(pickDefined({ on: options?.on, error: options?.error }))
		const read = this.#create('read', this.#read.bind(this), BROWSER_TOOL_CUT_FOOTER)
		const click = this.#create('click', this.#click.bind(this), BROWSER_TOOL_CUT_FOOTER)
		const type = this.#create('type', this.#type.bind(this), BROWSER_TOOL_CUT_FOOTER)
		const wait = this.#create('wait', this.#wait.bind(this), BROWSER_TOOL_CUT_FOOTER)
		this.#native = Object.freeze(
			page === undefined
				? [read, click, type, wait]
				: [
						read,
						click,
						type,
						this.#create('press', this.#press.bind(this), BROWSER_TOOL_CUT_FOOTER),
						this.#create('navigate', this.#navigate.bind(this), BROWSER_TOOL_CUT_FOOTER),
						wait,
					],
		)
		this.#dialogTool =
			page === undefined
				? undefined
				: this.#create('dialog', this.#dialog.bind(this), BROWSER_TOOL_CUT_FOOTER)
		this.#contextTools = Object.freeze(
			options?.context === undefined
				? []
				: [this.#create('switch', this.#switch.bind(this), BROWSER_TOOL_CUT_FOOTER)],
		)
		this.#journeys =
			options?.journeys === undefined
				? undefined
				: new BrowserJourneyToolset(this, {
						...options.journeys,
						notes: this.#consumeNotes.bind(this),
					})
	}

	get emitter(): EmitterInterface<BrowserToolsetEventMap> {
		return this.#emitter
	}

	#refuseOption(fault: OptionFault): Error {
		return fault.key === 'limit'
			? new BrowserError('ARGUMENT', 'Browser toolset limit must be a positive integer', {
					subject: 'toolset',
					limit: isNumber(fault.received) ? fault.received : String(fault.received),
				})
			: optionFaultToError(fault, 'BrowserToolset')
	}

	#checkOptions(resolved: { readonly limit: number }): void {
		if (resolved.limit < 1) {
			throw new BrowserError('ARGUMENT', 'Browser toolset limit must be a positive integer', {
				subject: 'toolset',
				limit: resolved.limit,
			})
		}
	}

	get tools(): ToolManagerInterface {
		return this.#manager
	}

	get limit(): number {
		return this.#limit
	}

	#readManager(target: ToolManagerInterface, key: string | symbol): unknown {
		if (key === 'execute') return this.#performManaged.bind(this)
		const value: unknown = Reflect.get(target, key, target)
		return typeof value === 'function' ? value.bind(target) : value
	}

	#performManaged(call: ToolCall, context?: ToolContext): Promise<ToolResult>
	#performManaged(calls: readonly ToolCall[], context?: ToolContext): Promise<readonly ToolResult[]>
	async #performManaged(
		calls: ToolCall | readonly ToolCall[],
		context?: ToolContext,
	): Promise<ToolResult | readonly ToolResult[]> {
		if (isArray(calls))
			return Promise.all(calls.map(async (call) => (await this.execute(call, context)).result))
		return (await this.execute(calls, context)).result
	}

	get native(): readonly ToolInterface[] {
		return this.#native
	}

	get view(): BrowserViewInterface {
		return this.#cursor
	}

	get held(): string | undefined {
		return this.#reservation?.name
	}

	redact(text: string): string {
		return redactBrowserText(text, [...this.#secrets])
	}

	describe(reference: string): string {
		const element = this.#descriptions.get(reference)
		return element === undefined
			? describeBrowserRefusal(
					reference,
					'UNKNOWN',
					'is not in the current view; call read for fresh refs',
				)
			: `Element ${reference} (${element.role} ${JSON.stringify(element.name)}) is not on this page; use a reference from the latest result.`
	}

	#remember(result: string, view: BrowserViewInterface): void {
		const references = new Set(
			[...result.matchAll(/\[ref=(e[1-9]\d*)\]/gu)].map((match) => match[1]),
		)
		for (const element of view.elements.elements()) {
			if (references.has(element.reference))
				this.#descriptions.set(element.reference, { role: element.role, name: element.name })
		}
	}

	#consumeNotes(): string {
		return this.redact(this.#drain())
	}

	async execute(call: ToolCall, context?: ToolContext): Promise<BrowserToolsetResult> {
		const tool = this.#tools.tool(call.name)
		const entry =
			(context === undefined ? undefined : this.#invocations.get(context)) ??
			(tool === undefined ? undefined : this.#handlers.get(tool))
		if (entry === undefined || context?.signal.aborted === true) {
			const result = await this.#tools.execute(call, context)
			const secret =
				call.name === 'type' && call.arguments['secret'] === true
					? call.arguments['text']
					: undefined
			return {
				result: result.success
					? {
							...result,
							value:
								isString(result.value) &&
								!BROWSER_JOURNEY_TOOL_NAMES.some((name) => name === call.name)
									? this.#boundReceipt(result.value, secret)
									: result.value,
						}
					: { ...result, error: this.#boundReceipt(result.error, secret, BROWSER_TOOL_CUT_FOOTER) },
			}
		}
		const signal = AbortSignal.any([
			context?.signal ?? new AbortController().signal,
			this.#lifetime.signal,
		])
		const started = performance.now()
		const acting = !BROWSER_OBSERVATION_TOOL_NAMES.includes(call.name)
		const { result, fault } = await this.#perform(
			call,
			entry.clause,
			entry.handler,
			acting,
			signal,
			context,
		)
		const state = this.#actions.get(signal)
		this.#actions.delete(signal)
		const action: BrowserAction | undefined =
			state?.arguments === undefined
				? undefined
				: {
						...state,
						action: call.name,
						arguments: state.arguments,
						outcome: result.success ? (state.outcome ?? 'done') : 'refused',
						receipt: result.success ? (state.receipt ?? String(result.value)) : result.error,
						elapsed: performance.now() - started,
					}
		if (action !== undefined) this.#emitter.emit('action', action)
		return {
			result,
			...(action === undefined ? {} : { action }),
			...(result.success ? {} : { fault }),
		}
	}

	async #perform(
		call: ToolCall,
		clause: string,
		handler: BrowserToolHandler,
		acting: boolean,
		signal: AbortSignal,
		context?: ToolContext,
	): Promise<BrowserToolsetResult> {
		try {
			if (acting) {
				const secret = call.name === 'type' && call.arguments['secret'] === true
				this.#actions.set(signal, {
					action: call.name,
					start: this.redact(this.#cursor.url),
					arguments: cloneJSONRecord(
						Object.fromEntries(
							Object.entries(call.arguments).filter(([key]) => !secret || key !== 'text'),
						),
					),
					...(secret ? { secret: true } : {}),
				})
			}
			const value = await this.#execute(call.name, clause, handler, call.arguments, {
				...context,
				signal,
			})
			return { result: { id: call.id, name: call.name, success: true, value } }
		} catch (error) {
			return {
				fault: error,
				result: {
					id: call.id,
					name: call.name,
					success: false,
					error: isError(error) ? error.message : String(error),
				},
			}
		}
	}

	async hold(name: string, options?: BrowserCallOptions): Promise<BrowserHoldInterface> {
		this.#live()
		const signal = AbortSignal.any([
			options?.signal ?? new AbortController().signal,
			this.#lifetime.signal,
		])
		signal.throwIfAborted()
		this.#holdable()
		const released = Promise.withResolvers<void>()
		const hold = new BrowserHold(name, { release: this.#releaseHold.bind(this, released) })
		const earlier = [...this.#holds.keys()]
		this.#holds.set(released, hold)
		try {
			if (earlier.length > 0)
				await this.#race(Promise.all(earlier.map((entry) => entry.promise)), '', signal)
			const turn = await this.#acquire(signal, false, true)
			try {
				signal.throwIfAborted()
				this.#reservation = hold
				this.#emitter.emit('hold', name)
				return hold
			} finally {
				turn.resolve()
			}
		} catch (error) {
			hold.destroy()
			throw error
		}
	}

	async follow(
		id: string,
		step: BrowserJourneyStepInput,
		options?: BrowserFollowOptions,
	): Promise<BrowserAction> {
		const context: ToolContext = {
			signal: options?.signal ?? new AbortController().signal,
			...(options?.caller === undefined ? {} : { caller: options.caller }),
		}
		const target =
			(step.action === 'click' || step.action === 'type') && step.target !== undefined
				? { ...step.arguments, ref: await this.#resolveTarget(id, step.target, options) }
				: step.arguments
		const secret =
			step.action === 'type' && options?.secret === true ? { ...target, secret: true } : target
		const args =
			step.action === 'switch' && step.tab !== undefined && this.#context !== undefined
				? { ...secret, tab: await this.#resolveTab(id, step.tab, options) }
				: secret
		const performed = await this.execute({ id, name: step.action, arguments: args }, context)
		const action = performed.action
		if (action === undefined)
			throw new BrowserError(
				'PROTOCOL',
				`${id}: ${performed.result.success ? String(performed.result.value) : performed.result.error}`,
			)
		if (
			(action.outcome !== 'done' && action.outcome !== 'interrupted') ||
			action.stage === 'requested' ||
			action.stage === 'committed'
		)
			throw new BrowserStepError(id, action)
		return action
	}

	async tabs(options?: BrowserCallOptions): Promise<readonly BrowserTab[]> {
		this.#live()
		const signal = AbortSignal.any([
			options?.signal ?? new AbortController().signal,
			this.#lifetime.signal,
		])
		signal.throwIfAborted()
		this.#refuseDialog()
		// A dialog that opens while the titles are read never interrupts the listing, because the
		// interruption is a receipt and this result is data.
		return this.#list(signal, false)
	}

	start(options?: BrowserCallOptions): Promise<void> {
		if (this.#destroying !== undefined) return Promise.reject(this.#ended())
		if (this.#starting === undefined) {
			// The startup runs in a continuation, so the shared promise exists before any listener
			// the startup triggers can call `start()` again.
			const starting = Promise.resolve().then(this.#begin.bind(this, options))
			this.#starting = starting
			void starting.catch(this.#forget.bind(this, starting))
		}
		return this.#starting
	}

	destroy(): Promise<void> {
		this.#destroying ??= this.#teardown()
		return this.#destroying
	}

	get #cursor(): BrowserViewInterface {
		return this.#page ?? this.#view
	}

	#create(
		name: BrowserToolName,
		handler: (
			args: Readonly<Record<string, unknown>>,
			context: ToolContext,
		) => Promise<readonly [body: string, footer: string]>,
		clause: string,
	): ToolInterface {
		const validated = this.#validate.bind(this, name, handler)
		const tool = createTool({
			...BROWSER_TOOL_COPY[name],
			strict: false,
			execute: this.#dispatch.bind(this, name, validated, clause),
		})
		this.#handlers.set(tool, { handler: validated, clause })
		return tool
	}

	async #dispatch(
		name: string,
		handler: (
			args: Readonly<Record<string, unknown>>,
			context: ToolContext,
		) => Promise<readonly [body: string, footer: string]>,
		clause: string,
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<unknown> {
		this.#live()
		if (name !== 'type' || args['secret'] !== true) context.signal.throwIfAborted()
		const invocation = { ...context }
		this.#invocations.set(invocation, { handler, clause })
		const performed = await this.execute({ id: name, name, arguments: args }, invocation)
		if (!performed.result.success)
			throw performed.fault ?? new BrowserError('PROTOCOL', performed.result.error)
		return performed.result.value
	}

	#admit(category: 'observation' | 'action', caller: unknown): void {
		const hold = this.#reservation ?? this.#holds.values().next().value
		if (hold !== undefined && caller !== hold.token && category !== 'observation')
			throw new BrowserError(
				'TOOLSET_BUSY',
				`The toolset is replaying ${hold.name} until it finishes; call read.`,
			)
	}

	#holdable(): void {
		const dialog = this.#page === undefined ? undefined : this.#dialogs.get(this.#page)
		if (dialog !== undefined || this.#pending.size > 0)
			throw new BrowserError(
				'TOOLSET_DIALOG',
				dialog === undefined
					? BROWSER_TOOL_PENDING_NOTE
					: renderBrowserReceipt({ action: '', dialog }),
			)
	}

	#releaseHold(released: PromiseWithResolvers<void>): void {
		const hold = this.#holds.get(released)
		this.#holds.delete(released)
		released.resolve()
		if (hold !== undefined && this.#reservation === hold) {
			this.#reservation = undefined
			this.#emitter.emit('release', hold.name)
		}
	}

	// Refuses a parameter the tool does not advertise before its handler reads any argument.
	#validate(
		name: BrowserToolName,
		handler: (
			args: Readonly<Record<string, unknown>>,
			context: ToolContext,
		) => Promise<readonly [body: string, footer: string]>,
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		validateBrowserToolArguments(BROWSER_TOOL_COPY[name], args)
		return handler(args, context)
	}

	// Every await is followed by a lifecycle check, so a `destroy()` that ran meanwhile leaves
	// nothing registered.
	async #begin(options?: BrowserCallOptions): Promise<void> {
		this.#live()
		const conflict = BROWSER_TOOL_NAMES.find((name) => {
			const held = this.#tools.tool(name)
			return held !== undefined && !this.#added.has(held)
		})
		if (conflict !== undefined) {
			throw new BrowserError(
				'TOOLSET_RESERVED',
				`The tool manager already holds a tool named ${conflict}, a name the browser toolset reserves`,
				{ name: conflict },
			)
		}
		const page = this.#page
		try {
			this.#listen(this.#source ?? page?.registry)
			if (this.#source === undefined && page !== undefined) await page.registry.start(options)
			this.#live()
			if (page !== undefined) await this.#watch(page)
			this.#live()
		} catch (error) {
			this.#listen(undefined)
			if (page !== undefined) await this.#unwatch(page)
			throw error
		}
		this.#tools.emitter.on('remove', this.#removeHandler)
		this.#tools.emitter.on('clear', this.#clearHandler)
		this.#started = true
		for (const tool of [...this.#native, ...this.#contextTools]) {
			this.#add(tool)
			this.#live()
		}
		this.#stage()
		await this.#adopt()
		this.#live()
	}

	// The one boundary every tool runs through; a handler returns its body and a footer the
	// boundary appends after cutting the body, and `clause` closes the footer of a cut body.
	async #execute(
		name: string,
		clause: string,
		handler: (
			args: Readonly<Record<string, unknown>>,
			context: ToolContext,
		) => Promise<readonly [body: string, footer: string]>,
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<string> {
		if (this.#destroying !== undefined) throw this.#ended()
		const signal = context.signal
		const secret = name === 'type' && args['secret'] === true ? args['text'] : undefined
		if (isString(secret) && secret !== '') this.#secrets.add(secret)
		try {
			signal.throwIfAborted()
			this.#admit(
				BROWSER_OBSERVATION_TOOL_NAMES.includes(name) || name === 'wait' ? 'observation' : 'action',
				context.caller,
			)
			if (name !== 'dialog') this.#refuseDialog()
			const [content, suffix] = await handler(args, { ...context, signal })
			const body = BROWSER_TOOL_NAMES.some((reserved) => reserved === name)
				? content
				: this.#boundReceipt(content, secret)
			const footer = suffix
			// A cancellation that lands while the handler finishes wins over its result.
			signal.throwIfAborted()
			const state = this.#actions.get(signal)
			if (state !== undefined)
				this.#actions.set(signal, {
					...state,
					receipt: boundBrowserText(body.split('\n\n')[0] ?? body, this.#limit, clause),
				})
			return BROWSER_TOOL_NAMES.some((reserved) => reserved === name)
				? `${body}${footer}`
				: this.#boundReceipt(`${this.#drain()}${body}${footer}`, secret, clause)
		} catch (error) {
			const original = isError(error) ? error.message : String(error)
			const message = this.#boundReceipt(original, secret)
			if (context.signal.aborted && error === context.signal.reason && message === original)
				throw error
			if (isBrowserError(error) && error.code === 'TOOLSET_RECEIPT') {
				this.#actions.set(signal, { ...this.#actions.get(signal), outcome: 'interrupted' })
				return this.#boundReceipt(`${this.#drain()}${message}`, secret, BROWSER_TOOL_CUT_FOOTER)
			}
			if (message === original && message.length <= this.#limit) throw error
			throw new BrowserError(
				isBrowserError(error) ? error.code : 'PROTOCOL',
				boundBrowserText(message, this.#limit, BROWSER_TOOL_CUT_FOOTER),
				isBrowserError(error) ? error.context : undefined,
			)
		}
	}

	// Redacts before splitting or clipping, which could otherwise retain only part of a secret.
	#boundReceipt(message: string, secret: unknown, clause?: string): string {
		const masked =
			isString(secret) && secret.length > 0
				? message.replaceAll(JSON.stringify(secret), '[redacted]').replaceAll(secret, '[redacted]')
				: message
		const redacted = redactBrowserText(masked, [...this.#secrets])
		return clause === undefined ? redacted : boundBrowserText(redacted, this.#limit, clause)
	}

	async read(options?: BrowserToolsetReadOptions): Promise<string> {
		this.#live()
		this.#refuseDialog()
		const from = options?.from ?? 1
		validateBrowserLines(from, options?.to)
		const limit = Math.min(options?.limit ?? this.#limit, this.#limit)
		const capture = new AbortController()
		const signal = AbortSignal.any([
			capture.signal,
			this.#lifetime.signal,
			...(options?.signal === undefined ? [] : [options.signal]),
		])
		try {
			const view = this.#cursor
			const deadline = performance.now() + (options?.timeout ?? BROWSER_TOOL_CAPTURE_MS)
			const outline = await this.#readOutline(view, deadline, signal, options)
			if (isString(outline)) return boundBrowserText(outline, limit, BROWSER_TOOL_CUT_FOOTER)
			const projection = outline.lines.map(renderBrowserLine).join('\n')
			const previous = this.#projections.get(view)
			const tabs =
				this.#context === undefined
					? []
					: ((await this.#bounded(this.#list(signal, true), deadline, '', signal)) ?? [])
			const result = renderBrowserPassage(
				{
					...outline,
					from,
					...(options?.to === undefined ? {} : { to: options.to }),
					...(options?.search === undefined
						? {}
						: { search: this.#boundReceipt(options.search, undefined) }),
					tabs: tabs.map((tab) => ({
						...tab,
						title: this.#boundReceipt(tab.title, undefined),
						url: this.#boundReceipt(tab.url, undefined),
					})),
					changed: previous !== undefined && previous !== projection,
					note: this.#boundReceipt(this.#peek(), undefined),
				},
				limit,
			)
			this.#projections.set(view, projection)
			this.#remember(result, view)
			this.#notes.length = 0
			return result
		} finally {
			capture.abort(new BrowserError('TOOLSET_SETTLED', 'the read settled'))
		}
	}

	async #readOutline(
		view: BrowserViewInterface,
		deadline: number,
		signal: AbortSignal,
		options?: BrowserToolsetReadOptions,
	): Promise<BrowserOutline | string> {
		for (const retry of [false, true]) {
			try {
				const outline = await this.#bounded(
					view.elements.outline({
						...options,
						timeout: Math.max(0, deadline - performance.now()),
						signal,
						limit: Number.MAX_SAFE_INTEGER,
						secrets: [...this.#secrets],
					}),
					deadline,
					'',
					signal,
				)
				if (outline === undefined) return BROWSER_TOOL_DEADLINE_NOTE
				return outline
			} catch (error) {
				if (
					signal.aborted ||
					!(isBrowserError(error) && error.code === 'ELEMENT') ||
					error.context?.['reason'] !== 'GONE'
				)
					throw error
				if (retry) return BROWSER_TOOL_CHANGED_NOTE
			}
		}
		throw new BrowserError('TOOLSET_CAPTURE', 'The page could not be captured; call read.')
	}

	async #read(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const from = parseBrowserToolInteger(args['from'])
		const to = parseBrowserToolInteger(args['to'])
		const search = args['search']
		if (
			from === undefined ||
			(args['to'] !== undefined && to === undefined) ||
			(search !== undefined && !isString(search))
		)
			throw new BrowserError(
				'ARGUMENT',
				'Read requires an integer from, an optional integer to, and optional search text.',
				{ subject: 'toolset' },
			)
		return [
			await this.read({
				from,
				...(to === undefined ? {} : { to }),
				...(search === undefined ? {} : { search }),
				signal: context.signal,
			}),
			'',
		]
	}

	async #click(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const turn = await this.#acquire(context.signal)
		const observation = { token: (this.#sequence += 1), frames: new Set<BrowserFrameInterface>() }
		const cleanup: Array<() => void> = []
		try {
			const element = this.#element(args['ref'], context.signal)
			const action = BROWSER_TYPED_ROLES.has(element.role)
				? `Clicked ${renderBrowserElement(element)}; call type with ${element.reference} to enter text`
				: `Clicked ${renderBrowserElement(element)}`
			const page = this.#page
			const frame = page === undefined ? undefined : this.#resolveFrame(page, element.reference)
			if (page !== undefined && frame !== undefined)
				await this.#observe(
					await this.#locate(page, frame, context.signal),
					frame,
					observation,
					context.signal,
				)
			const record =
				page === undefined || frame === undefined
					? undefined
					: this.#recordAction(page, frame, cleanup)
			const popups = page === undefined ? undefined : this.#preparePopups(page, cleanup)
			return [
				await this.#settle(
					element.click({ signal: context.signal }),
					action,
					context.signal,
					this.#view.trusted,
					record,
					popups,
					observation,
				),
				'',
			]
		} finally {
			for (const close of cleanup) close()
			try {
				await this.#unobserve(observation, context.signal)
			} finally {
				turn.resolve()
			}
		}
	}

	async #type(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const text = readBrowserToolString(args, 'text')
		const submit = args['submit']
		const secret = args['secret']
		if (secret !== undefined && !isBoolean(secret))
			throw new BrowserError('ARGUMENT', 'The secret parameter must be a boolean.', {
				subject: 'toolset',
				key: 'secret',
			})
		if (submit !== undefined && !isBoolean(submit)) {
			throw new BrowserError('ARGUMENT', 'The submit parameter must be a boolean.', {
				subject: 'toolset',
				key: 'submit',
			})
		}

		const turn = await this.#acquire(context.signal)
		const observation = { token: (this.#sequence += 1), frames: new Set<BrowserFrameInterface>() }
		const cleanup: Array<() => void> = []
		try {
			const element = this.#element(args['ref'], context.signal)
			// The role the latest capture recorded decides, so a control that takes no text is
			// refused before any protocol command reaches it.
			if (!BROWSER_TYPED_ROLES.has(element.role)) {
				const projection = this.#projections.get(this.#cursor)
				const fields = this.#cursor.elements
					.elements()
					.filter((candidate) => BROWSER_TYPED_ROLES.has(candidate.role))
					.map((candidate) => ({
						element: candidate,
						position: projection?.indexOf(`[ref=${candidate.reference}]`) ?? 0,
					}))
					.filter((candidate) => candidate.position >= 0)
					.sort((left, right) => left.position - right.position)
					.map((candidate) => renderBrowserElement(candidate.element))
				throw new BrowserError(
					'TOOLSET_ROLE',
					`Element ${renderBrowserElement(element)} takes no text; ${fields.length > 0 ? `to type, use ${fields.join(' or ')}` : `call click for ${/^[aeiou]/i.test(element.role) ? 'an' : 'a'} ${element.role}`}.`,
					{ reference: element.reference, role: element.role },
				)
			}
			const chosen = `Selected ${secret === true ? 'a secret' : JSON.stringify(text)} in ${renderBrowserElement(element)} (programmatic)`
			const typed = `Typed ${secret === true ? 'a secret' : JSON.stringify(text)} into ${renderBrowserElement(element)}`
			// The observer and the record precede the edit, because the inserted text or the chosen
			// option can run a handler that submits the form.
			const page = this.#page
			const frame = page === undefined ? undefined : this.#resolveFrame(page, element.reference)
			if (page !== undefined && frame !== undefined && submit === true)
				await this.#observe(
					await this.#locate(page, frame, context.signal),
					frame,
					observation,
					context.signal,
				)
			const record =
				page === undefined || frame === undefined
					? undefined
					: this.#recordAction(page, frame, cleanup)
			const popups =
				page === undefined || submit !== true ? undefined : this.#preparePopups(page, cleanup)
			// A combobox or listbox role names a select element or a text input with suggestions;
			// the receipt names the path taken, and a dialog mid-edit names the path attempted.
			const choosing = element.role === 'combobox' || element.role === 'listbox'
			const edit = choosing
				? this.#choose(element, text, context.signal)
				: element.fill(text, { signal: context.signal }).then(() => false)
			// The edit is the first input, so a navigation it starts wins the race as a click's does:
			// the unfinished edit stays the queue barrier, and no submission is sent through the
			// reference that navigation replaces.
			const attempted = choosing ? chosen : typed
			const started = record?.wait({ signal: context.signal }).then(
				() => undefined,
				() => new Promise<undefined>(() => undefined),
			)
			const selected = await this.#command(
				started === undefined ? edit : Promise.race([started, edit]),
				attempted,
				edit,
			)
			if (selected === undefined)
				return [
					await this.#settle(
						edit.then(() => undefined),
						attempted,
						context.signal,
						this.#view.trusted,
						record,
						popups,
						observation,
					),
					'',
				]
			const action = selected ? chosen : typed
			if (submit !== true) {
				return [
					await this.#settle(Promise.resolve(), action, context.signal, this.#view.trusted, record),
					'',
				]
			}
			// The page placement submits with a trusted Enter, so its receipt names the submission
			// only when the observer recorded one; the DOM placement calls `requestSubmit()`.
			return [
				await this.#settle(
					element.submit({ signal: context.signal }),
					page === undefined ? `${action} and submitted the form` : `${action} and pressed Enter`,
					context.signal,
					this.#view.trusted,
					record,
					popups,
					observation,
					page === undefined
						? undefined
						: { explicit: true, action: `${action} and submitted the form` },
				),
				'',
			]
		} finally {
			for (const close of cleanup) close()
			try {
				await this.#unobserve(observation, context.signal)
			} finally {
				turn.resolve()
			}
		}
	}

	async #press(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const key = normalizeBrowserKey(readBrowserToolString(args, 'key'))
		const turn = await this.#acquire(context.signal)
		const observation = { token: (this.#sequence += 1), frames: new Set<BrowserFrameInterface>() }
		const cleanup: Array<() => void> = []
		try {
			const page = this.#paged()
			// The focused document receives the keys, so every document one census lists is observed,
			// and only the main frame's must install.
			const frames = await this.#race(page.frames(), '', context.signal)
			await this.#observe(frames, page.id, observation, context.signal)
			const record = page.navigation.record(page.id)
			cleanup.push(record.destroy.bind(record))
			const popups = key === 'Enter' ? this.#preparePopups(page, cleanup) : undefined
			// The keyboard takes no signal and sends each release without one, so the signal is
			// checked before the first key goes down.
			context.signal.throwIfAborted()
			const action = `Pressed ${key}`
			return [
				await this.#settle(
					page.keyboard.press(key),
					action,
					context.signal,
					true,
					record,
					popups,
					observation,
					key === 'Enter' ? { explicit: false, action } : undefined,
					true,
				),
				'',
			]
		} finally {
			for (const close of cleanup) close()
			try {
				await this.#unobserve(observation, context.signal)
			} finally {
				turn.resolve()
			}
		}
	}

	async #navigate(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const url = readBrowserToolString(args, 'url')
		const parsed = URL.canParse(url) ? new URL(url) : undefined
		if (parsed === undefined) {
			throw new BrowserError(
				'TOOLSET_SCHEME',
				`Navigation refused: ${JSON.stringify(url)} is not an absolute URL.`,
				{ url },
			)
		}
		if (!this.#schemes.includes(parsed.protocol)) {
			throw new BrowserError(
				'TOOLSET_SCHEME',
				`Navigation refused: the ${parsed.protocol} scheme is not allowed; use ${this.#schemes.join(' or ')}.`,
				{ url },
			)
		}
		const turn = await this.#acquire(context.signal)
		const page = this.#paged()
		this.#navigating = page
		const record = page.navigation.record(page.id)
		try {
			// The page's load wait rejects with the signal's reason after its cleanup, so the
			// command stays the queue's barrier until that cleanup settles.
			const navigation = page.navigate(url, { condition: 'load', signal: context.signal })
			const result = await this.#command(navigation, `Navigating to ${url}`, navigation)
			const settled = await record.settle({ signal: context.signal, timeout: 0 })
			this.#actions.set(context.signal, {
				...this.#actions.get(context.signal),
				stage: 'loaded',
				...(settled?.reason === undefined ? {} : { reason: settled.reason }),
			})
			const action = `Navigated to ${result.url}`
			return [
				this.#window(await this.#capture(action, context.signal), renderBrowserReceipt({ action })),
				'',
			]
		} finally {
			if (this.#navigating === page) this.#navigating = undefined
			record.destroy()
			turn.resolve()
		}
	}

	async #wait(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const text = readBrowserToolString(args, 'text')
		const seconds = args['timeout']
		const absent = args['absent']
		if (absent !== undefined && !isBoolean(absent)) {
			throw new BrowserError('ARGUMENT', 'The absent parameter must be a boolean.', {
				subject: 'toolset',
				key: 'absent',
			})
		}
		if (seconds !== undefined && (!isFiniteNumber(seconds) || seconds <= 0)) {
			throw new BrowserError(
				'ARGUMENT',
				'The timeout parameter must be a positive number of seconds.',
				{ subject: 'toolset', key: 'timeout' },
			)
		}
		const timeout = Math.min(
			seconds === undefined ? BROWSER_TOOL_TIMEOUT_MS : Math.ceil(seconds * 1000),
			BROWSER_TOOL_TIMEOUT_LIMIT_MS,
		)
		const quoted = JSON.stringify(text)
		try {
			await this.#race(
				this.#cursor.wait(text, { timeout, signal: context.signal, absent: absent === true }),
				`Waited for ${quoted}${absent === true ? ' to leave' : ''}`,
				context.signal,
			)
			return [
				this.#window(
					await this.#capture('', context.signal),
					`${quoted} is ${absent === true ? 'not ' : ''}on the page.`,
					absent === true ? undefined : text,
				),
				'',
			]
		} catch (error) {
			if (
				!context.signal.aborted &&
				isBrowserError(error) &&
				error.code === 'TIMEOUT' &&
				error.context?.['operation'] === 'wait'
			) {
				this.#actions.set(context.signal, {
					...this.#actions.get(context.signal),
					outcome: 'timeout',
				})
				return [
					this.#window(
						await this.#capture('', context.signal),
						absent === true
							? `${quoted} is still on the page after ${timeout / 1000} s.`
							: `${quoted} did not appear within ${timeout / 1000} s.`,
					),
					'',
				]
			}
			throw error
		}
	}

	async #dialog(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const accept = args['accept']
		const text = args['text']
		if (!isBoolean(accept)) {
			throw new BrowserError('ARGUMENT', 'The accept parameter must be a boolean.', {
				subject: 'toolset',
				key: 'accept',
			})
		}
		if (text !== undefined && !isString(text)) {
			throw new BrowserError('ARGUMENT', 'The text parameter must be a string.', {
				subject: 'toolset',
				key: 'text',
			})
		}
		const turn = await this.#acquire(context.signal, true)
		try {
			const page = this.#paged()
			const dialog = this.#dialogs.get(page)
			if (dialog === undefined) {
				throw new BrowserError('TOOLSET_DIALOG', 'No dialog is open; call read.')
			}
			context.signal.throwIfAborted()
			if (accept) await dialog.accept(text)
			else await dialog.dismiss()
			if (this.#dialogs.get(page) === dialog) this.#dialogs.delete(page)
			this.#stage()
			const action = `${accept ? 'Accepted' : 'Dismissed'} the ${dialog.category} dialog ${JSON.stringify(dialog.message)}`
			return [
				this.#window(await this.#capture(action, context.signal), renderBrowserReceipt({ action })),
				'',
			]
		} finally {
			turn.resolve()
		}
	}

	async #switch(
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const tab = readBrowserToolString(args, 'tab')
		const turn = await this.#acquire(context.signal)
		try {
			const pages = this.#context?.pages() ?? []
			const match = /^t?([1-9]\d*)$/i.exec(tab.trim())
			const page = match === null ? undefined : pages[Number(match[1]) - 1]
			if (page === undefined) {
				throw new BrowserError(
					'TOOLSET_TAB',
					`Tab ${JSON.stringify(tab)} is not open; call read.`,
					{ tab },
				)
			}
			const action = `Switched to t${pages.indexOf(page) + 1} ${page.url}`
			this.#actions.set(context.signal, {
				...this.#actions.get(context.signal),
				tab: { url: page.url, title: await page.title({ signal: context.signal }) },
			})
			await this.#select(page)
			const front = page.send('Page.bringToFront', undefined, { signal: context.signal })
			await this.#command(front, action, front)
			return [
				this.#window(await this.#capture(action, context.signal), renderBrowserReceipt({ action })),
				'',
			]
		} finally {
			turn.resolve()
		}
	}

	async #invoke(
		tool: ToolInterface,
		synthetic: boolean,
		args: Readonly<Record<string, unknown>>,
		context: ToolContext,
	): Promise<readonly [string, string]> {
		const turn = await this.#acquire(context.signal)
		try {
			const input = synthetic
				? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'purpose'))
				: args
			const command = Promise.resolve(tool.execute(input, context))
			const output = await this.#command(command, `Called ${tool.name}`, command, context.signal)
			return [renderBrowserToolOutput(output), '']
		} finally {
			turn.resolve()
		}
	}

	// Lists context tabs; a dialog can interrupt a window while its tab titles are being read.
	#list(signal: AbortSignal, interruptible: boolean): Promise<readonly BrowserTab[]> {
		const pages = this.#context?.pages() ?? []
		return this.#race(
			Promise.all(pages.map((page, index) => this.#tab(page, index, signal))),
			'',
			signal,
			interruptible,
		)
	}

	async #tab(page: BrowserPageInterface, index: number, signal: AbortSignal): Promise<BrowserTab> {
		const title = await page
			.title({ signal, timeout: BROWSER_TOOL_TIMEOUT_MS })
			.catch((error: unknown) => {
				// A tab that does not answer its title is still listed.
				if (signal.aborted) throw error
				return ''
			})
		return { id: `t${index + 1}`, title, url: page.url, current: page === this.#page }
	}

	// Refuses while a dialog is open on the current page, naming the dialog.
	#refuseDialog(): void {
		const dialog = this.#page === undefined ? undefined : this.#dialogs.get(this.#page)
		if (dialog !== undefined)
			throw new BrowserError('TOOLSET_DIALOG', renderBrowserReceipt({ action: '', dialog }))
	}

	async #choose(
		element: BrowserElementInterface,
		text: string,
		signal: AbortSignal,
	): Promise<boolean> {
		try {
			await element.select([text], { signal })
			return true
		} catch (error) {
			// The combobox role also names a text input with a suggestion list, which the select
			// function refuses and which takes typed text instead.
			if (!isBrowserError(error) || !error.message.includes('not a select control')) throw error
		}
		await element.fill(text, { signal })
		return false
	}

	#element(value: unknown, signal: AbortSignal): BrowserElementInterface {
		const reference = requireBrowserReference(value)
		const element = this.#cursor.elements.element(reference)
		if (element === undefined) {
			throw new BrowserError('ELEMENT', this.describe(reference), {
				reference: reference,
				reason: 'UNKNOWN',
			})
		}
		const frame = this.#page === undefined ? undefined : this.#resolveFrame(this.#page, reference)
		this.#actions.set(signal, {
			...this.#actions.get(signal),
			target: {
				role: element.role,
				name: element.name,
				reference: element.reference,
				...(frame === undefined || frame === this.#page?.id ? {} : { frame }),
			},
		})
		return element
	}

	#paged(): BrowserPageInterface {
		if (this.#page === undefined) {
			throw new BrowserError('TOOLSET_PAGE', 'This view has no page')
		}
		return this.#page
	}

	// Waits for the action queue and for a command an earlier receipt left pending.
	async #acquire(
		signal: AbortSignal,
		answer = false,
		holding = false,
	): Promise<PromiseWithResolvers<void>> {
		const previous = this.#tail
		const turn = Promise.withResolvers<void>()
		this.#tail = previous.then(() => turn.promise)
		try {
			await this.#race(previous, '', signal, !answer)
			if (holding) this.#holdable()
			if (!answer && this.#pending.size > 0)
				await this.#race(Promise.all(this.#pending), '', signal, !answer)
			const action = this.#actions.get(signal)
			if (action !== undefined)
				this.#actions.set(signal, { ...action, start: this.redact(this.#cursor.url) })
		} catch (error) {
			turn.resolve()
			if (isBrowserError(error) && error.code === 'TOOLSET_RECEIPT') {
				throw new BrowserError('TOOLSET_DIALOG', error.message)
			}
			throw error
		}
		return turn
	}

	// Races an action's command against the start of a navigation in its frame or an ancestor, then
	// bounds the settlement of the navigation the action started and the view capture by one
	// deadline, of which the capture keeps `BROWSER_TOOL_CAPTURE_MS` for itself. A command that settles
	// first leaves a form submission's navigation to start later, so the observation's reads name the
	// destinations the record also waits for under the same deadline. The record selects and follows
	// the navigation; this method holds no frame, session, loader, or request state. `enter` marks an
	// action that pressed Enter to submit: `explicit` when the model asked for the submission whatever
	// the Enter's target, and the `action` line that replaces the attempt when a read recorded a
	// submission, or when the settled navigation's reason names a form submission, which a form in a
	// document the observer does not cover can start; a navigation with another reason or none does
	// not prove one. A popup the input opened is part of the settlement: after the navigation, the
	// popup record waits within the same bound for the popups its reports name, and the view moves to
	// the first open one before the capture, so the receipt carries the popup's view and the move.
	// `focus` adds the focused referenced row of the captured view to the status.
	async #beginSettlement(
		command: Promise<void>,
		action: string,
		signal: AbortSignal,
		record?: BrowserNavigationRecordInterface,
		observation?: BrowserToolObservation,
	): Promise<BrowserToolSettlement> {
		try {
			// A wait that ends without a start leaves the command to decide the race.
			const started = record?.wait({ signal }).then(
				() => true,
				() => new Promise<boolean>(() => undefined),
			)
			const input = command.then(() => false)
			const first = await this.#command(
				started === undefined ? input : Promise.race([started, input]),
				action,
				command,
			)
			return { first, deadline: performance.now() + BROWSER_TOOL_TIMEOUT_MS }
		} catch (error) {
			record?.destroy()
			if (observation !== undefined) await this.#unobserve(observation, signal)
			throw error
		}
	}

	async #settle(
		command: Promise<void>,
		action: string,
		signal: AbortSignal,
		trusted: boolean,
		record?: BrowserNavigationRecordInterface,
		popups?: BrowserPopupRecordInterface,
		observation?: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		enter?: { readonly explicit: boolean; readonly action: string },
		focus = false,
	): Promise<string> {
		const { first, deadline } = await this.#beginSettlement(
			command,
			action,
			signal,
			record,
			observation,
		)
		try {
			const bound = deadline - BROWSER_TOOL_CAPTURE_MS
			if (first) this.#parkInput(command)
			const submissions =
				first || observation === undefined
					? { destinations: [], prevented: false, submitted: undefined, implicit: false }
					: await this.#readSubmissions(observation, action, signal, bound)
			const navigation =
				record === undefined
					? undefined
					: await this.#race(
							record.settle({
								destinations: submissions.destinations,
								timeout: Math.max(0, bound - performance.now()),
								signal,
							}),
							action,
							signal,
						)
			signal.throwIfAborted()
			const opened =
				popups === undefined
					? []
					: await this.#race(
							popups.settle({ timeout: Math.max(0, bound - performance.now()), signal }),
							action,
							signal,
						)
			signal.throwIfAborted()
			const popup = opened.find((page) => !page.closed)
			if (popup !== undefined) await this.#followPopup(popup, action, signal, bound)
			// Without a surviving destination and a navigation, the observer names what became of the
			// submission: a listener handled it, or no form received the Enter the action asked for.
			const unmoved = navigation === undefined && submissions.destinations.length === 0
			const changed =
				unmoved && submissions.prevented && observation !== undefined
					? await this.#waitSubmission(observation, record, action, signal, bound)
					: false
			const settled =
				changed && record !== undefined
					? await record.settle({ timeout: Math.max(0, bound - performance.now()), signal })
					: navigation
			if (settled !== undefined)
				this.#actions.set(signal, {
					...this.#actions.get(signal),
					stage: settled.stage,
					...(settled.reason === undefined ? {} : { reason: settled.reason }),
				})
			const status =
				settled?.stage === 'committed'
					? `the page is still loading ${settled.url}`
					: settled?.stage === 'requested'
						? `it requested ${settled.url} and the page did not change`
						: unmoved && submissions.prevented
							? changed
								? BROWSER_TOOL_HANDLED_STATUS
								: BROWSER_TOOL_UNCHANGED_STATUS
							: unmoved &&
								  submissions.submitted === false &&
								  (enter?.explicit === true || (enter !== undefined && submissions.implicit))
								? 'no form received the submission'
								: undefined
			const line =
				enter !== undefined &&
				(submissions.submitted === true ||
					settled?.reason === 'formSubmissionGet' ||
					settled?.reason === 'formSubmissionPost')
					? enter.action
					: action
			const captured = await this.#capture(line, signal, deadline)
			const clause =
				focus && captured.focus !== undefined ? `focus is on ${captured.focus}` : undefined
			const parts = [status, clause].filter((part) => part !== undefined)
			return this.#window(
				captured,
				renderBrowserReceipt({
					action: line,
					trusted,
					...(parts.length === 0 ? {} : { status: parts.join('; ') }),
				}),
			)
		} finally {
			record?.destroy()
			if (observation !== undefined) await this.#unobserve(observation, signal, deadline)
		}
	}

	#recordAction(
		page: BrowserPageInterface,
		frame: string,
		cleanup: Array<() => void>,
	): BrowserNavigationRecordInterface {
		const record = page.navigation.record(frame)
		cleanup.push(record.destroy.bind(record))
		return record
	}

	#preparePopups(
		page: BrowserPageInterface,
		cleanup: Array<() => void>,
	): BrowserPopupRecordInterface {
		const popups = page.popups.record()
		const arrivals = new BrowserPopupArrivals()
		this.#arrivals.add(arrivals)
		cleanup.push(popups.destroy.bind(popups), this.#flush.bind(this, arrivals))
		return popups
	}

	// Hands the popups announced during the action to the popup handler after the action ends, which
	// moves the view to none the action already moved it past.
	#flush(arrivals: BrowserPopupArrivals): void {
		this.#arrivals.delete(arrivals)
		for (const [opener, popup] of arrivals.entries) this.#handlePopup(opener, popup)
	}

	// Moves the view to a popup the action opened and records it as the action's tab; a title the
	// popup cannot answer within `bound` is empty.
	async #followPopup(
		popup: BrowserPageInterface,
		action: string,
		signal: AbortSignal,
		bound: number,
	): Promise<void> {
		const title = await this.#bounded(
			popup.title({ signal }).catch((error: unknown) => {
				if (signal.aborted) throw error
				return ''
			}),
			bound,
			action,
			signal,
		)
		this.#actions.set(signal, {
			...this.#actions.get(signal),
			tab: { url: popup.url, title: title ?? '' },
		})
		await this.#select(popup, `The view moved to a new tab: ${popup.url}.`)
	}

	// Races a command that carries the signal itself; a dialog leaves it pending for the next
	// action to await.
	async #command<T>(
		step: Promise<T>,
		action: string,
		command: Promise<unknown>,
		signal?: AbortSignal,
	): Promise<T> {
		try {
			return await this.#race(step, action, signal)
		} catch (error) {
			if (isBrowserError(error) && error.code === 'TOOLSET_RECEIPT') this.#parkInput(command)
			throw error
		}
	}

	#parkInput(command: Promise<unknown>): void {
		const pending = command.then(
			() => undefined,
			() => undefined,
		)
		this.#pending.add(pending)
		void pending.then(() => {
			this.#pending.delete(pending)
		})
	}

	// Returns the frame whose document receives an input on the referenced element: the frame the
	// element manager recorded for it, or the main frame.
	// Returns the reference of the one element of the current view that carries the target's role
	// and exact name; the stored reference and selector are evidence a developer reads, never a lookup.
	async #resolveTarget(
		id: string,
		target: BrowserJourneyTarget,
		options?: BrowserCallOptions,
	): Promise<string> {
		const name = target.name
		if (!isString(name))
			throw new BrowserError(
				'JOURNEY_INPUT',
				`Step ${id} binds its target name to parameter ${JSON.stringify(name.parameter)}; pass the name itself.`,
				{ step: id, parameter: name.parameter },
			)
		const matches = await this.#cursor.elements.find(
			{ role: target.role, name, exact: true },
			options,
		)
		const [element] = matches
		if (matches.length === 1 && element !== undefined) return element.reference
		throw new BrowserError(
			matches.length === 0 ? 'JOURNEY_TARGET' : 'JOURNEY_AMBIGUOUS',
			`Step ${id} names ${target.role} ${JSON.stringify(name)}, which ${matches.length === 0 ? 'no element carries' : `${matches.length} elements carry`}; call edit to remove or replace ${id}.`,
		)
	}

	// Returns the id of the one open tab that carries the step's URL and title.
	async #resolveTab(
		id: string,
		tab: BrowserJourneyTab,
		options?: BrowserCallOptions,
	): Promise<string> {
		const matches = (await this.tabs(options)).filter(
			(candidate) => candidate.title === tab.title && candidate.url === tab.url,
		)
		const [match] = matches
		if (matches.length === 1 && match !== undefined) return match.id
		throw new BrowserError(
			matches.length === 0 ? 'JOURNEY_TARGET' : 'JOURNEY_AMBIGUOUS',
			`${id}: The tab ${JSON.stringify(tab.title)} at ${tab.url} ${matches.length === 0 ? 'is not open' : 'is ambiguous'}; call read.`,
		)
	}

	#resolveFrame(page: BrowserPageInterface, reference: string): string {
		return page.elements.element(reference)?.frame ?? page.id
	}

	// Lists the document of `frame` as one census lists it, whose isolated world the observer runs
	// in, or none.
	async #locate(
		page: BrowserPageInterface,
		frame: string,
		signal: AbortSignal,
	): Promise<readonly BrowserFrameInterface[]> {
		const frames = await this.#race(page.frames(), '', signal)
		return frames.filter((candidate) => candidate.id === frame)
	}

	// Installs the observer the action's token owns in each of `frames` concurrently; the action owns
	// a document from the moment its installation is sent, so every exit removes it. The document of
	// `required` receives the input and must install, or the action is refused before any input;
	// another document's failure leaves it unobserved.
	async #observe(
		frames: readonly BrowserFrameInterface[],
		required: string,
		observation: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		signal: AbortSignal,
	): Promise<void> {
		const installs = frames.map((frame) => {
			observation.frames.add(frame)
			return this.#install(frame, observation.token, signal)
		})
		const installed = await this.#race(Promise.all(installs), '', signal)
		if (!frames.some((frame, index) => frame.id === required && installed[index] === true))
			throw new BrowserError(
				'TOOLSET_OBSERVE',
				`The action was not sent: frame ${required}, which receives the input, could not be observed for a form submission; call read.`,
				{ frame: required },
			)
	}

	async #install(
		frame: BrowserFrameInterface,
		token: number,
		signal: AbortSignal,
	): Promise<boolean> {
		try {
			await frame.evaluate(compileSubmitObserverExpression(token), { signal })
			return true
		} catch (error) {
			if (signal.aborted) throw error
			return false
		}
	}

	// Reads every document the action still owns within `bound` and returns the destination of each
	// surviving submission, whether a listener prevented one, and whether an Enter reached an input
	// a form owns. `submitted` is true when any read recorded a submission, false when every
	// document answered and none did, and undefined otherwise; a read that fails or runs out of time
	// adds nothing, because the record already holds any navigation the input started in its frame
	// or an ancestor.
	async #readSubmissions(
		observation: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		action: string,
		signal: AbortSignal,
		bound: number,
	): Promise<{
		readonly destinations: readonly BrowserDestination[]
		readonly prevented: boolean
		readonly submitted: boolean | undefined
		readonly implicit: boolean
	}> {
		const reads = await Promise.all(
			[...observation.frames].map((frame) =>
				this.#readSubmission(frame, observation, action, signal, bound),
			),
		)
		const answered = reads.flatMap((read) => (read === undefined ? [] : [read]))
		return {
			destinations: answered.flatMap((read) => read.destinations),
			prevented: answered.some((read) => read.prevented),
			submitted: answered.some((read) => read.submitted)
				? true
				: answered.length > 0 && answered.length === reads.length
					? false
					: undefined,
			implicit: answered.some((read) => read.implicit),
		}
	}

	// Returns undefined for a read that failed, ran out of time, found no observer to read, or
	// answered a record whose members are not the read's types, which leaves the outcome unknown.
	async #readSubmission(
		frame: BrowserFrameInterface,
		observation: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		action: string,
		signal: AbortSignal,
		bound: number,
	): Promise<
		| {
				readonly destinations: readonly BrowserDestination[]
				readonly prevented: boolean
				readonly submitted: boolean
				readonly implicit: boolean
		  }
		| undefined
	> {
		try {
			const read = await this.#bounded(
				frame.evaluate(compileSubmitReadExpression(observation.token), { signal }),
				bound,
				action,
				signal,
			)
			if (!isRecord(read)) return undefined
			const { destinations, prevented, submitted, implicit } = read
			if (
				!isArray(destinations) ||
				!destinations.every(isString) ||
				!isBoolean(prevented) ||
				!isBoolean(submitted) ||
				!isBoolean(implicit)
			)
				return undefined
			return {
				destinations: destinations
					.filter(
						(relationship): relationship is BrowserDestinationRelationship =>
							relationship === 'self' || relationship === 'parent' || relationship === 'top',
					)
					.map((relationship) => ({ frame: frame.id, relationship })),
				prevented,
				submitted,
				implicit,
			}
		} catch (error) {
			if (signal.aborted || (isBrowserError(error) && error.code === 'TOOLSET_RECEIPT')) {
				throw error
			}
			return undefined
		}
	}

	async #waitSubmission(
		observation: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		record: BrowserNavigationRecordInterface | undefined,
		action: string,
		signal: AbortSignal,
		bound: number,
	): Promise<boolean> {
		const remaining = Math.max(0, bound - performance.now())
		const waits = [...observation.frames].map((frame) =>
			frame
				.evaluate(compileSubmitWaitExpression(observation.token, remaining), {
					signal,
					timeout: remaining + BROWSER_TOOL_CAPTURE_MS,
				})
				.then(
					(value) => (value === true ? true : new Promise<boolean>(() => undefined)),
					async (error: unknown) => {
						if (signal.aborted) throw error
						const frames = await this.#page?.frames()
						return frames?.some(
							(current) => current.id === frame.id && current.url === frame.url,
						) === true
							? new Promise<boolean>(() => undefined)
							: true
					},
				),
		)
		if (record !== undefined)
			waits.push(
				record.wait({ signal }).then(
					() => true,
					() => new Promise<boolean>(() => undefined),
				),
			)
		return (await this.#bounded(Promise.race(waits), bound, action, signal)) === true
	}

	// Sends the removal of every observer the action still owns, without the action's signal, and
	// awaits it within the receipt's remaining deadline, or `BROWSER_TOOL_CAPTURE_MS` before the receipt
	// started one, unless the action's signal aborts the wait with its reason. A JavaScript dialog
	// blocks every evaluation until it is answered, and an aborted action ends at once, so neither
	// waits for the removal to land. The token keeps a late removal
	// from touching a later action's observer, and a replaced document took its observer with it.
	async #unobserve(
		observation: { readonly token: number; readonly frames: Set<BrowserFrameInterface> },
		signal: AbortSignal,
		deadline?: number,
	): Promise<void> {
		const frames = [...observation.frames]
		observation.frames.clear()
		if (frames.length === 0) return
		const removal = Promise.allSettled(
			frames.map((frame) =>
				frame.evaluate(compileSubmitReleaseExpression(observation.token), {
					timeout: BROWSER_TOOL_CAPTURE_MS,
				}),
			),
		)
		if (signal.aborted || (this.#page !== undefined && this.#dialogs.has(this.#page))) return
		await this.#bounded(
			removal,
			deadline ?? performance.now() + BROWSER_TOOL_CAPTURE_MS,
			'',
			signal,
		).catch((error: unknown) => {
			if (signal.aborted) throw error
		})
	}

	// Settles with the step, or rejects with the receipt naming a dialog that opens on the view
	// first, or with the signal's reason.
	async #race<T>(
		step: Promise<T>,
		action: string,
		signal?: AbortSignal,
		interruptible = true,
	): Promise<T> {
		const interrupt = Promise.withResolvers<never>()
		const abort = signal === undefined ? undefined : this.#abandon.bind(this, interrupt, signal)
		if (interruptible) this.#interrupts.set(interrupt, action)
		if (abort !== undefined) signal?.addEventListener('abort', abort, { once: true })
		if (signal?.aborted === true) interrupt.reject(signal.reason)
		const dialog = this.#page === undefined ? undefined : this.#dialogs.get(this.#page)
		if (interruptible && dialog !== undefined) this.#interrupt(dialog)
		try {
			return await Promise.race([step, interrupt.promise])
		} finally {
			this.#interrupts.delete(interrupt)
			if (abort !== undefined) signal?.removeEventListener('abort', abort)
		}
	}

	#abandon(interrupt: PromiseWithResolvers<never>, signal: AbortSignal): void {
		interrupt.reject(signal.reason)
	}

	#interrupt(dialog: BrowserDialogInterface): void {
		for (const [interrupt, action] of this.#interrupts) {
			interrupt.reject(
				new BrowserError('TOOLSET_RECEIPT', renderBrowserReceipt({ action, dialog })),
			)
		}
	}

	// Races a step against a deadline inside the dialog and abort race; the deadline's timer is
	// cleared whenever that race settles, whichever branch wins.
	async #bounded<T>(
		step: Promise<T>,
		deadline: number,
		action: string,
		signal?: AbortSignal,
	): Promise<T | undefined> {
		const lapse = Promise.withResolvers<undefined>()
		const timer = setTimeout(lapse.resolve, Math.max(0, deadline - performance.now()), undefined)
		try {
			return await this.#race(Promise.race([step, lapse.promise]), action, signal)
		} finally {
			clearTimeout(timer)
		}
	}

	// Captures the view a receipt carries within the receipt's deadline; a capture that fails or
	// runs out of time is reported in the receipt, because the action it follows already
	// happened. An abort or a dialog still ends the receipt.
	async #capture(
		action: string,
		signal: AbortSignal,
		deadline = performance.now() + BROWSER_TOOL_TIMEOUT_MS,
	): Promise<BrowserCaptureResult> {
		if (deadline - performance.now() < 1)
			return { note: BROWSER_TOOL_DEADLINE_NOTE, focus: undefined, tabs: [] }
		// The capture belongs to the receipt: settling the receipt aborts it, so no readiness wait
		// or protocol call outlives the receipt. The deadline alone ends the capture; the outline's
		// own timeout sits past it, so a capture that runs out always reports the deadline note.
		// The outline carries the caller's signal, so an abort rejects with its pending protocol
		// entry's reason.
		const receipt = new AbortController()
		const options = {
			signal: AbortSignal.any([signal, receipt.signal]),
			timeout: BROWSER_TOOL_TIMEOUT_MS,
			limit: Number.MAX_SAFE_INTEGER,
			secrets: [...this.#secrets],
		}
		try {
			const listing = await this.#bounded(
				this.#list(options.signal, true),
				deadline,
				action,
				signal,
			).then(
				(tabs) => ({ tabs: tabs ?? [] }),
				(error: unknown) => ({ error }),
			)
			if ('error' in listing)
				return await this.#captureFailure(listing.error, [], options, deadline, action, signal)
			const tabs = listing.tabs
			try {
				const outline = await this.#bounded(
					this.#cursor.elements.outline(options),
					deadline,
					action,
				)
				return outline === undefined
					? { note: BROWSER_TOOL_DEADLINE_NOTE, focus: undefined, tabs: [] }
					: { outline, focus: outline.focus, tabs }
			} catch (error) {
				return await this.#captureFailure(error, tabs, options, deadline, action, signal)
			}
		} finally {
			receipt.abort(new BrowserError('TOOLSET_SETTLED', 'the receipt settled'))
		}
	}

	async #captureFailure(
		error: unknown,
		tabs: readonly BrowserTab[],
		options: BrowserOutlineOptions,
		deadline: number,
		action: string,
		signal: AbortSignal,
	): Promise<BrowserCaptureResult> {
		if (signal.aborted || (isBrowserError(error) && error.code === 'TOOLSET_RECEIPT')) {
			throw error
		}
		if (
			!(isBrowserError(error) && error.code === 'ELEMENT') ||
			error.context?.['reason'] !== 'GONE'
		) {
			return {
				note: `(The view could not be read: ${isError(error) ? error.message : String(error)}; call read.)`,
				focus: undefined,
				tabs,
			}
		}
		// A navigation replaced the document mid-capture; the outline waits for the replacing
		// document's readiness before it reads once more, inside the same deadline.
		try {
			const outline = await this.#bounded(this.#cursor.elements.outline(options), deadline, action)
			return outline === undefined
				? { note: BROWSER_TOOL_DEADLINE_NOTE, focus: undefined, tabs: [] }
				: { outline, focus: outline.focus, tabs }
		} catch (retry) {
			if (signal.aborted || (isBrowserError(retry) && retry.code === 'TOOLSET_RECEIPT')) {
				throw retry
			}
			return { note: BROWSER_TOOL_CHANGED_NOTE, focus: undefined, tabs: [] }
		}
	}

	#window(captured: BrowserCaptureResult, receipt: string, text?: string): string {
		const bounded = this.#boundReceipt(receipt, undefined)
		const outline = captured.outline
		if (outline === undefined)
			return this.#boundReceipt(
				bounded + '\n\n' + (captured.note ?? BROWSER_TOOL_CHANGED_NOTE),
				undefined,
				BROWSER_TOOL_CUT_FOOTER,
			)
		const from = text === undefined ? 1 : findBrowserText(outline.lines, text)
		const passage = {
			...outline,
			from,
			tabs: captured.tabs.map((tab) => ({
				...tab,
				title: this.#boundReceipt(tab.title, undefined),
				url: this.#boundReceipt(tab.url, undefined),
			})),
			changed: false,
			note: this.#boundReceipt(this.#peek(), undefined),
		}
		const result = renderBrowserReceiptWindow(passage, bounded, this.#limit)
		this.#projections.set(this.#cursor, outline.lines.map(renderBrowserLine).join('\n'))
		this.#remember(result, this.#cursor)
		this.#notes.length = 0
		return result
	}

	#peek(): string {
		const supplied = this.#notices?.()
		if (supplied) this.#notes.push(supplied)
		return this.#notes.length === 0 ? '' : `${this.#notes.join(' ')}\n\n`
	}

	// Returns the pending move notes as a block that leads the next result, and forgets them.
	#drain(): string {
		const notes = this.#peek()
		this.#notes.length = 0
		return notes
	}

	// A failed startup lets a later `start()` try again, unless `destroy()` ended the toolset.
	#forget(starting: Promise<void>): void {
		if (this.#starting === starting && this.#destroying === undefined) this.#starting = undefined
	}

	#live(): void {
		if (this.#destroying !== undefined) throw this.#ended()
	}

	#ended(): BrowserError {
		return new BrowserError('CLOSED', 'the browser session ended', { subject: 'toolset' })
	}

	#current(generation: number, source: BrowserToolSourceInterface): boolean {
		return (
			generation === this.#generation &&
			this.#destroying === undefined &&
			source === this.#following
		)
	}

	#add(tool: ToolInterface): void {
		this.#added.add(tool)
		this.#tools.add(tool)
	}

	#withdraw(tool: ToolInterface): void {
		if (this.#tools.tool(tool.name) === tool) this.#tools.remove(tool.name)
		this.#added.delete(tool)
	}

	// Advertises `dialog` while the current page has an open dialog and the manager holds no other
	// tool under the name.
	#stage(): void {
		const staged = this.#dialogTool
		if (staged === undefined || !this.#started || this.#destroying !== undefined) return
		const open = this.#page !== undefined && this.#dialogs.has(this.#page)
		const held = this.#tools.tool('dialog')
		if (open && held === undefined) this.#add(staged)
		else if (!open && held === staged) this.#withdraw(staged)
	}

	#listen(source: BrowserToolSourceInterface | undefined): void {
		this.#following?.emitter.off('change', this.#changeHandler)
		this.#following = source
		source?.emitter.on('change', this.#changeHandler)
	}

	async #select(page: BrowserPageInterface, note?: string): Promise<void> {
		if (this.#destroying !== undefined) return
		this.#page = page
		this.#generation += 1
		if (note !== undefined) this.#notes.push(note)
		this.#stage()
		this.#emitter.emit('select', page)
		if (this.#source === undefined) {
			for (const tool of this.#adopted.values()) this.#withdraw(tool)
			this.#adopted.clear()
		}
		try {
			await this.#watch(page)
			if (this.#source === undefined && this.#page === page) {
				this.#listen(page.registry)
				await page.registry.start()
			}
		} catch {
			// A page that closes while the view moves to it refuses the subscriptions; its close
			// event returns the view.
			return
		}
		await this.#adopt()
	}

	async #adoptSource(
		source: BrowserToolSourceInterface,
	): Promise<readonly ToolInterface[] | undefined> {
		const adopted = await settle(() => source.adopt())
		return adopted.success ? adopted.value : undefined
	}

	// Re-checks the lifecycle, the generation, and the source after every synchronous emission,
	// because a manager or toolset listener can re-enter.
	async #adopt(): Promise<void> {
		const source = this.#following
		if (source === undefined || this.#destroying !== undefined || !this.#started) return
		this.#generation += 1
		const generation = this.#generation
		const adopted = await this.#adoptSource(source)
		if (adopted === undefined) return
		if (!this.#current(generation, source)) return
		const census = source.tools?.()
		const reasons = new Map<string, BrowserToolsetReason>()
		const kept = new Map<
			string,
			{ readonly tool: ToolInterface; readonly parameters: Readonly<Record<string, unknown>> }
		>()
		for (const name of (census ?? []).map((tool) => tool.name)) {
			const reason = reasons.has(name) ? undefined : this.#reason(name, census)
			if (reason !== undefined) reasons.set(name, reason)
		}
		for (const tool of adopted) {
			if (reasons.has(tool.name) || kept.has(tool.name)) continue
			const parameters = deriveBrowserToolSchema(tool.parameters)
			const reason =
				this.#reason(tool.name, census) ?? (parameters === undefined ? 'schema' : undefined)
			if (reason !== undefined) reasons.set(tool.name, reason)
			else if (parameters !== undefined) kept.set(tool.name, { tool, parameters })
		}
		for (const [name, tool] of [...this.#adopted]) {
			if (kept.has(name)) continue
			this.#adopted.delete(name)
			this.#withdraw(tool)
			if (!this.#current(generation, source)) return
		}
		for (const [name, { tool, parameters }] of kept) {
			const held = this.#tools.tool(name)
			if (held !== undefined && !this.#added.has(held)) {
				reasons.set(name, 'held')
				continue
			}
			const handler = this.#invoke.bind(this, tool, parameters !== tool.parameters)
			const wrapper = createTool({
				name,
				...(tool.title === undefined ? {} : { title: tool.title }),
				...(tool.description === undefined ? {} : { description: tool.description }),
				...(tool.summary === undefined ? {} : { summary: tool.summary }),
				parameters,
				annotations: { ...tool.annotations, untrusted: true },
				execute: this.#dispatch.bind(this, name, handler, BROWSER_TOOL_CUT_FOOTER),
			})
			this.#handlers.set(wrapper, {
				handler,
				clause: BROWSER_TOOL_CUT_FOOTER,
			})
			this.#adopted.set(name, wrapper)
			this.#add(wrapper)
			if (!this.#current(generation, source)) return
			this.#emitter.emit('adopt', wrapper)
			if (!this.#current(generation, source)) return
		}
		for (const [name, reason] of reasons) {
			this.#emitter.emit('skip', name, reason)
			if (!this.#current(generation, source)) return
		}
	}

	// Decides a skip by name, then by the registration the source selects for the name: the
	// current page's frame, then the earlier registration.
	#reason(
		name: string,
		census: readonly BrowserTool[] | undefined,
	): BrowserToolsetReason | undefined {
		if (
			name === 'unresolved' ||
			BROWSER_TOOL_NAMES.some((reserved) => reserved === name) ||
			(this.#journeys !== undefined &&
				BROWSER_JOURNEY_TOOL_NAMES.some((reserved) => reserved === name))
		)
			return 'reserved'
		const held = this.#tools.tool(name)
		if (held !== undefined && !this.#added.has(held)) return 'held'
		if (!BROWSER_TOOL_NAME_PATTERN.test(name)) return 'pattern'
		const registrations = census?.filter((tool) => tool.name === name) ?? []
		const selected = registrations.find((tool) => tool.frame === this.#page?.id) ?? registrations[0]
		if (selected === undefined) return undefined
		if (deriveBrowserToolSchema(selected.schema) === undefined) return 'schema'
		if (selected.annotation.debugging === true) return 'debugging'
		return undefined
	}

	async #watch(page: BrowserPageInterface): Promise<void> {
		if (this.#watches.has(page)) return
		const watch: {
			readonly dialog: (dialog: BrowserDialogInterface) => void
			readonly popup: (page: BrowserPageInterface) => void
			readonly close: () => void
			readonly closed: CDPHandler
		} = {
			dialog: this.#handleDialog.bind(this, page),
			popup: this.#handlePopup.bind(this, page),
			close: this.#handleClose.bind(this, page),
			closed: this.#handleClosed.bind(this, page),
		}
		this.#watches.set(page, watch)
		page.emitter.on('dialog', watch.dialog)
		page.emitter.on('popup', watch.popup)
		page.emitter.on('close', watch.close)
		await page.subscribe('Page.javascriptDialogClosed', watch.closed)
		// A watch removed while its subscriptions were landing releases what landed after.
		if (this.#watches.get(page) !== watch) await this.#release(page, watch)
	}

	async #unwatch(page: BrowserPageInterface): Promise<void> {
		const watch = this.#watches.get(page)
		if (watch === undefined) return
		this.#watches.delete(page)
		await this.#release(page, watch)
	}

	async #release(
		page: BrowserPageInterface,
		watch: {
			readonly dialog: (dialog: BrowserDialogInterface) => void
			readonly popup: (page: BrowserPageInterface) => void
			readonly close: () => void
			readonly closed: CDPHandler
		},
	): Promise<void> {
		page.emitter.off('dialog', watch.dialog)
		page.emitter.off('popup', watch.popup)
		page.emitter.off('close', watch.close)
		await page.unsubscribe('Page.javascriptDialogClosed', watch.closed)
	}

	async #teardown(): Promise<void> {
		// The journey toolset goes first, so its replay releases its hold and writes its run while
		// the emitter and the manager still stand.
		await this.#journeys?.destroy()
		this.#reservation?.destroy()
		this.#generation += 1
		this.#lifetime.abort(this.#ended())
		this.#listen(undefined)
		for (const tool of [...this.#added]) this.#withdraw(tool)
		this.#tools.emitter.off('remove', this.#removeHandler)
		this.#tools.emitter.off('clear', this.#clearHandler)
		await Promise.all([...this.#watches.keys()].map((page) => this.#unwatch(page)))
		this.#dialogs.clear()
		this.#adopted.clear()
		this.#descriptions.clear()
		this.#emitter.destroy()
	}

	#handleChange(): void {
		void this.#adopt()
	}

	#handleRemove(tool: ToolInterface): void {
		this.#added.delete(tool)
		if (this.#adopted.get(tool.name) === tool) this.#adopted.delete(tool.name)
	}

	#handleClear(tools: readonly ToolInterface[]): void {
		for (const tool of tools) this.#handleRemove(tool)
	}

	#handleDialog(page: BrowserPageInterface, dialog: BrowserDialogInterface): void {
		if (this.#navigating === page && dialog.category === 'beforeunload') {
			// `navigate` leaves the page at the model's request, so it answers the leave prompt; a
			// failed answer stages the dialog like any other.
			void dialog.accept().catch(this.#record.bind(this, page, dialog))
			return
		}
		this.#record(page, dialog)
	}

	#record(page: BrowserPageInterface, dialog: BrowserDialogInterface): void {
		this.#dialogs.set(page, dialog)
		if (page !== this.#page) return
		this.#stage()
		this.#interrupt(dialog)
	}

	#handleClosed(page: BrowserPageInterface): void {
		this.#dialogs.delete(page)
		if (page === this.#page) this.#stage()
	}

	// Follows a popup opened outside an action; one announced during an action that holds a popup
	// record waits for that action, and after the view moved to it, its opener is no longer the view.
	#handlePopup(opener: BrowserPageInterface, popup: BrowserPageInterface): void {
		if (opener !== this.#page || popup.closed) return
		if (this.#arrivals.size > 0) {
			for (const arrivals of this.#arrivals) arrivals.admit(opener, popup)
			return
		}
		void this.#select(popup, `The view moved to a new tab: ${popup.url}.`)
	}

	#handleClose(page: BrowserPageInterface): void {
		void this.#unwatch(page)
		this.#dialogs.delete(page)
		const origin = this.#origin
		if (page !== this.#page || origin === undefined || page === origin) return
		const opener = page.opener
		const target = opener !== undefined && !opener.closed ? opener : origin
		void this.#select(target, `The tab ${page.url} closed; the view returned to ${target.url}.`)
	}
}
