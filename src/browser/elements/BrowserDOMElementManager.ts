import type {
	BrowserCallOptions,
	BrowserElementInterface,
	BrowserElementManagerInterface,
	BrowserElementQuery,
	BrowserWaitOptions,
	BrowserOutline,
	BrowserOutlineNode,
	BrowserOutlineOptions,
} from '@src/core'
import type { BrowserDOMElementInterface, BrowserDOMElementManagerInput } from '../types.js'
import { attempt, isInteger } from '@orkestrel/contract'
import {
	BROWSER_INTERACTIVE_ROLES,
	BROWSER_OUTLINE_LIMIT,
	BROWSER_REFERENCE_PREFIX,
	BrowserError,
	filterBrowserOutline,
	normalizeBrowserName,
	parseBrowserReference,
	renderBrowserOutline,
	validateBrowserTimeout,
	describeBrowserRefusal,
} from '@src/core'
import { BrowserDOMElement } from './BrowserDOMElement.js'
import { BrowserDOMOutline } from '../BrowserDOMOutline.js'
import { BrowserAncestors } from '../BrowserAncestors.js'
import { BrowserDOMWait } from '../BrowserDOMWait.js'
import { BROWSER_DOCUMENT_TIMEOUT_MS, BROWSER_TYPED_INPUTS } from '../constants.js'
import {
	collectBrowserRoots,
	computeBrowserName,
	computeBrowserRole,
	listenBrowserNavigation,
	matchesBrowserOmitted,
	readBrowserStates,
} from '../helpers.js'

/**
 * Outlines a DOM document from its elements and binds stable references to the interactive ones.
 *
 * @remarks
 * Rows come in document order from a `TreeWalker` over the flat tree: an open shadow root
 * contributes its rows in place of its host's children, a `slot` its assigned nodes, and a
 * same-origin `iframe` its document's rows, while a cross-origin one renders
 * `iframe "NAME" (cross-origin, not readable)`. An element that `matchesBrowserHidden` reports is
 * omitted with its subtree, a scope root in such a subtree yields no row, and an element that
 * `matchesBrowserInvisible` reports yields no row of its own. An element whose role
 * `BROWSER_INTERACTIVE_ROLES` names receives a reference bound through a `WeakRef`, which never
 * changes while the manager holds it, and a reference number is never reused. Every outline or
 * query that encounters a bound element records its role and name afresh, and the element's
 * wrapper reports that latest capture, also after the manager drops the reference. A reference
 * and a reading from any walked document record that document's epoch, which advances on its own
 * navigation events and on the view's; that document's `pagehide` drops its references. A form
 * carrying a `toolname` attribute renders `[tool=NAME]` after its role and name. A row carries
 * `focused` when its element is the active element of its own document or shadow root. Rows carry
 * pressed, expanded, and selected states through the Chromium mapping in `readBrowserStates`.
 * A `select` row is followed by one `option` row per option, named by its label. Whitespace between two texts of
 * one block renders as one space, as a rendered `br` between them does, and texts with neither
 * between them stay joined. A CSS query
 * searches the document the view drives, not its child documents or shadow trees. After the
 * input's `signal` aborts, `outline`, `find`, and `wait` reject with its reason.
 *
 * `wait` parks a `BrowserDOMWait` bound to the view's lifetime over every root that
 * `collectBrowserRoots` reaches from its scope, reconciled at every observed mutation and frame
 * `load`. A shadow root attached after the wait began is a declared limit: the wait discovers it
 * at the next observed mutation or `load`, so a match inserted there with no other observed
 * change is not seen before the deadline.
 *
 * @example
 * ```ts
 * import { BrowserDOMElementManager } from '@orkestrel/browser/browser'
 *
 * document.body.innerHTML = '<button>Save</button>'
 * const release = new AbortController()
 * const manager = new BrowserDOMElementManager({
 *   document: () => document,
 *   navigation: () => 0,
 *   signal: release.signal,
 * })
 * const outline = await manager.outline()
 * const buttons = await manager.find({ role: 'button' })
 * await buttons[0]?.click()
 * release.abort()
 * ```
 */
export class BrowserDOMElementManager implements BrowserElementManagerInterface<BrowserDOMElementInterface> {
	readonly #input: BrowserDOMElementManagerInput
	readonly #records = new Map<
		string,
		{ readonly node: WeakRef<Element>; readonly element: BrowserDOMElement }
	>()
	readonly #identities = new WeakMap<Element, string>()
	readonly #descriptions = new WeakMap<
		WeakRef<Element>,
		Pick<BrowserElementInterface, 'role' | 'name'>
	>()
	readonly #epochs = new WeakMap<Document, number>()
	readonly #watched = new WeakSet<Document>()
	#count = 0
	#positions = new WeakMap<Node, string>()

	constructor(input: BrowserDOMElementManagerInput) {
		this.#input = input
	}

	/** Captures the document as a document-order outline, binding a reference to each interactive element. */
	async outline(options?: BrowserOutlineOptions): Promise<BrowserOutline> {
		this.#input.signal.throwIfAborted()
		const limit = options?.limit ?? BROWSER_OUTLINE_LIMIT
		if (!isInteger(limit) || limit < 0) {
			throw new BrowserError('ARGUMENT', 'Outline limit must be a nonnegative integer', { limit })
		}
		options?.signal?.throwIfAborted()
		const document = this.#input.document()
		const epoch = this.#epoch(new WeakRef(document))
		const rows = this.#capture(this.#root(document, options?.within), options?.within)
		if (document !== this.#input.document() || epoch !== this.#epoch(new WeakRef(document)))
			throw new BrowserError('ELEMENT', describeBrowserRefusal({ subject: 'outline' }, 'GONE'), {
				subject: 'outline',
				reason: 'GONE',
			})
		return renderBrowserOutline(document.URL, document.title, rows, limit, options?.secrets)
	}

	/** Returns the elements matching `query` within an optional referenced element. */
	async find(
		query: BrowserElementQuery,
		options?: BrowserCallOptions,
	): Promise<readonly BrowserDOMElementInterface[]> {
		this.#input.signal.throwIfAborted()
		options?.signal?.throwIfAborted()
		return this.#find(query)
	}

	/** Resolves with the elements matching `query` once a mutation or a finished transition produces a match. */
	async wait(
		query: BrowserElementQuery,
		options?: BrowserWaitOptions,
	): Promise<readonly BrowserDOMElementInterface[]> {
		this.#input.signal.throwIfAborted()
		const start = performance.now()
		const timeout = options?.timeout ?? BROWSER_DOCUMENT_TIMEOUT_MS
		validateBrowserTimeout(timeout)
		const signal =
			options?.signal === undefined
				? this.#input.signal
				: AbortSignal.any([options.signal, this.#input.signal])
		return await new BrowserDOMWait({
			roots: this.#roots.bind(this, query.within),
			check: this.#match.bind(this, query, options?.absent === true),
			timeout,
			start,
			signal,
			subject: 'Element wait',
		}).execute()
	}

	/** Returns the element a reference names, or `undefined` when it is unknown. */
	element(reference: string): BrowserDOMElementInterface | undefined {
		return this.#records.get(parseBrowserReference(reference) ?? '')?.element
	}

	/** Returns every element the manager holds a reference to. */
	elements(): readonly BrowserDOMElementInterface[] {
		for (const [reference, record] of this.#records) {
			if (record.node.deref() === undefined) this.#records.delete(reference)
		}
		return [...this.#records.values()].map((record) => record.element)
	}

	/** Drops every reference the manager holds. */
	clear(): void {
		this.#records.clear()
	}

	// Reports the elements a wait settles on, or undefined while it keeps waiting.
	#match(
		query: BrowserElementQuery,
		absent: boolean,
	): readonly BrowserDOMElementInterface[] | undefined {
		const found = this.#find(query)
		return (absent ? found.length === 0 : found.length > 0) ? found : undefined
	}

	#find(query: BrowserElementQuery): readonly BrowserDOMElement[] {
		const root = this.#root(this.#input.document(), query.within)
		const matches = filterBrowserOutline(this.#capture(root, query.within), query).flatMap(
			(row) => {
				const record = this.#records.get(row.reference ?? '')
				return record === undefined ? [] : [record.element]
			},
		)
		const css = query.css
		if (css === undefined) return matches
		const selected = attempt(() => Array.from(root.querySelectorAll(css)))
		if (!selected.success) {
			throw new BrowserError('ELEMENT_QUERY', `CSS query is invalid: ${css}`, { css })
		}
		const bound = selected.value.map((element) => {
			const role = computeBrowserRole(element) ?? 'generic'
			return this.#bind(element, role, computeBrowserName(element, role))
		})
		if (query.role === undefined && query.name === undefined) return bound
		return matches.filter((element) => bound.includes(element))
	}

	// Walks one scope; a scope root in an omitted subtree yields no row.
	#capture(root: Element, within?: string): readonly BrowserOutlineNode[] {
		const rows: BrowserOutlineNode[] = []
		this.#positions = new WeakMap()
		if (within === undefined || !matchesBrowserOmitted(root)) this.#walk(root, rows, false)
		return rows
	}

	// Resolves the element an outline, query, or wait is scoped to.
	#root(document: Document, within?: string): Element {
		if (within === undefined) return document.documentElement
		const node = this.#records.get(parseBrowserReference(within) ?? '')?.node.deref()
		if (node === undefined || !node.isConnected || node.ownerDocument.defaultView === null) {
			throw new BrowserError('ELEMENT', describeBrowserRefusal(within, 'GONE'), {
				reference: within,
				reason: 'GONE',
			})
		}
		return node
	}

	// Collects the roots a wait observes, re-read after every mutation batch and frame load.
	#roots(within?: string): readonly Node[] {
		return collectBrowserRoots(this.#root(this.#input.document(), within))
	}

	#walk(root: Element | ShadowRoot, rows: BrowserOutlineNode[], muted: boolean): void {
		new BrowserDOMOutline({
			root,
			rows,
			muted,
			positions: this.#positions,
			watch: this.#watch.bind(this),
			walk: this.#walk.bind(this),
			text: this.#text.bind(this),
			row: this.#row.bind(this),
		}).capture()
	}

	// Subscribes one time to a walked document's navigation events.
	#watch(document: Document): void {
		const view = document.defaultView
		if (this.#watched.has(document) || view === null) return
		this.#watched.add(document)
		listenBrowserNavigation(
			view,
			this.#advance.bind(this, new WeakRef(document)),
			this.#input.signal,
		)
	}

	// Advances one document's epoch; its unload drops the references bound in it.
	#advance(document: WeakRef<Document>, event: Event): void {
		const target = document.deref()
		if (target === undefined) return
		this.#epochs.set(target, (this.#epochs.get(target) ?? 0) + 1)
		if (event.type !== 'pagehide') return
		for (const [reference, record] of this.#records) {
			const node = record.node.deref()
			if (node === undefined || node.ownerDocument === target) this.#records.delete(reference)
		}
	}

	// Reads the epoch a reading from one document records; a collected document reads -1.
	#epoch(document: WeakRef<Document>): number {
		const target = document.deref()
		return target === undefined ? -1 : this.#input.navigation() + (this.#epochs.get(target) ?? 0)
	}

	#text(rows: BrowserOutlineNode[], text: string, parent?: Node): void {
		rows.push({
			id: String(rows.length),
			parent: parent === undefined ? undefined : this.#parent(parent),
			children: [],
			backend: undefined,
			frame: undefined,
			ignored: false,
			role: 'StaticText',
			name: normalizeBrowserName(text),
			description: undefined,
			value: undefined,
			properties: {},
			session: '',
			reference: undefined,
		})
	}

	#row(
		element: Element,
		role: string,
		view: Window & typeof globalThis,
		id: string,
	): BrowserOutlineNode {
		const name = computeBrowserName(element, role)
		const tool = element.localName === 'form' ? element.getAttribute('toolname') : null
		const reference =
			BROWSER_INTERACTIVE_ROLES.has(role) || tool !== null
				? this.#bind(element, role, name).reference
				: undefined
		const input = element instanceof view.HTMLInputElement ? element : undefined
		const checked =
			input !== undefined && (input.type === 'checkbox' || input.type === 'radio')
				? input.checked
				: element.getAttribute('aria-checked') === 'true'
		// Focus inside a shadow tree leaves its host as the document's active element, so the
		// element is compared with the active element of its own root.
		const root = element.getRootNode()
		const focused =
			(root instanceof view.Document || root instanceof view.ShadowRoot) &&
			root.activeElement === element
		const value =
			element instanceof view.HTMLSelectElement
				? Array.from(element.selectedOptions, (option) => option.label).join(', ')
				: element instanceof view.HTMLTextAreaElement
					? element.value
					: input?.type === 'password'
						? '•'.repeat(input.value.length)
						: input === undefined
							? undefined
							: input.type === 'password'
								? undefined
								: BROWSER_TYPED_INPUTS.has(input.type) || input.type === 'range'
									? input.value
									: undefined
		return {
			id: reference ?? id,
			parent: this.#parent(element.parentNode),
			children: [],
			backend: undefined,
			frame: undefined,
			ignored: false,
			role,
			name,
			description: undefined,
			value,
			properties: {
				level:
					role === 'heading'
						? Number(element.getAttribute('aria-level') ?? element.localName.slice(1))
						: undefined,
				url: element instanceof view.HTMLAnchorElement ? element.href : undefined,
				password: input?.type === 'password',
				checked,
				disabled: element.matches(':disabled'),
				focused,
				...readBrowserStates(element, role),
			},
			...(tool === null || tool === '' ? {} : { tool }),
			session: '',
			reference,
		}
	}

	#parent(node: Node | null): string | undefined {
		for (const current of new BrowserAncestors({ node, parent: (entry) => entry.parentNode })) {
			const id = this.#positions.get(current)
			if (id !== undefined) return id
		}
		return undefined
	}

	#bind(element: Element, role: string, name: string): BrowserDOMElement {
		const known = this.#identities.get(element)
		const existing = known === undefined ? undefined : this.#records.get(known)
		if (existing !== undefined) {
			this.#descriptions.set(existing.node, { role, name })
			return existing.element
		}
		this.#count += 1
		const reference = `${BROWSER_REFERENCE_PREFIX}${this.#count}`
		const node = new WeakRef(element)
		const description = { role, name }
		this.#descriptions.set(node, description)
		const created = new BrowserDOMElement({
			reference,
			description: this.#description.bind(this, node, description),
			node,
			current: this.#holds.bind(this, reference),
			navigation: this.#epoch.bind(this, new WeakRef(element.ownerDocument)),
		})
		this.#records.set(reference, { node, element: created })
		this.#identities.set(element, reference)
		return created
	}

	#holds(reference: string): boolean {
		return this.#records.has(reference)
	}

	// Reads the latest capture of a binding; the entry lives as long as the wrapper's weak node.
	#description(
		node: WeakRef<Element>,
		captured: Pick<BrowserElementInterface, 'role' | 'name'>,
	): Pick<BrowserElementInterface, 'role' | 'name'> {
		return this.#descriptions.get(node) ?? captured
	}
}
