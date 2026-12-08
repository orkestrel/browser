import type { BrowserInterface } from '@src/server'
import type {
	BrowserAction,
	BrowserContextInterface,
	BrowserPageInterface,
	BrowserToolSourceEventMap,
	BrowserToolsetInterface,
	BrowserToolsetResult,
} from '@src/core'
import type {
	BrowserJourneyConnectionInterface,
	BrowserJourneyStageInterface,
	FixtureServerInterface,
} from '../../setupServer.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	BROWSER_LEGACY_JOURNEY_JSON,
	BrowserFixtureValue,
	createBrowserConcurrentJourneyStore,
} from '../../setup.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isRecord, isString } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { createRecorder, createTeardown, requireValue, waitForCondition } from '@orkestrel/test'
import { createTool, createToolManager } from '@orkestrel/tool'
import {
	BrowserContext,
	BROWSER_TOOL_LIMIT,
	compileBrowserJourney,
	createBrowserRecorder,
	createBrowserReplay,
	createBrowserToolset,
	createCDPClient,
	createInMemoryBrowserJourneyStore,
	renderBrowserRun,
} from '@src/core'
import {
	createBrowser,
	createWebSocketCDPTransport,
	createFileBrowserJourneyStore,
	createFileBrowserRunStore,
} from '@src/server'
import {
	createBrowserJourneyStage,
	createFixtureServer,
	createTempDirectory,
	requireDocumentBundle,
	reservePort,
} from '../../setupServer.js'
import {
	maskBrowserReferences,
	requireDocumentToolset,
	requireOutlineReference,
	requireSystemBrowser,
	requireToolText,
	SERVICE_BROWSER_ARGS,
} from '../../setupServices.js'
import {
	BrowserJourneyTransportRecorder,
	BROWSER_JOURNEY_ABORT_JOURNEY,
	BROWSER_JOURNEY_EVENT_COUNTER,
	BROWSER_JOURNEY_GAP_CASE,
	BROWSER_JOURNEY_HOLD_JOURNEY,
	BROWSER_JOURNEY_INPUT_CASES,
	BROWSER_JOURNEY_MODULE_CASES,
	BROWSER_JOURNEY_PASSWORD_HTML,
	BROWSER_JOURNEY_PREFIX_JOURNEY,
	BROWSER_JOURNEY_PREPARATION_CASES,
	BROWSER_JOURNEY_PREPARED_JOURNEY,
	BROWSER_JOURNEY_PRESS_JOURNEY,
	BROWSER_JOURNEY_SECRET,
	BROWSER_JOURNEY_SEQUENCE_CASES,
	BROWSER_JOURNEY_SERVICE_CASES,
	BROWSER_JOURNEY_SLOW_HTML,
	BROWSER_JOURNEY_TARGET_HTML,
	BROWSER_JOURNEY_TARGET_LOG,
	BROWSER_JOURNEY_TIMEOUT_CONTROL,
	BROWSER_JOURNEY_TIMEOUT_JOURNEY,
	createBrowserJourneyFixture,
	createBrowserJourneySequenceJourney,
	createBrowserJourneyServiceJourney,
	instrumentBrowserJourneyModule,
	openBrowserJourneyPage,
	readBrowserJourneyOutcome,
	requireBrowserJourneyElement,
} from '../../setup.js'

describe('journey semantic replay', () => {
	const cleanup = createTeardown()
	const browser = new BrowserFixtureValue<BrowserInterface | undefined>(undefined)
	const fixtures = new BrowserFixtureValue<FixtureServerInterface | undefined>(undefined)
	const context = new BrowserFixtureValue<BrowserContextInterface | undefined>(undefined)
	const page = new BrowserFixtureValue<BrowserPageInterface | undefined>(undefined)
	const toolset = new BrowserFixtureValue<BrowserToolsetInterface | undefined>(undefined)
	const transport = new BrowserFixtureValue<BrowserJourneyTransportRecorder | undefined>(undefined)

	beforeAll(async () => {
		fixtures.value = await createFixtureServer()
		cleanup.add(() => fixtures.required.destroy())
		const profile = createTempDirectory('journey-service-')
		cleanup.add(() => profile.destroy())
		const port = await reservePort()
		browser.value = createBrowser({
			executable: requireSystemBrowser().executable,
			headless: true,
			profile: profile.path,
			args: SERVICE_BROWSER_ARGS,
			cdp: { port },
			timeout: 20_000,
		})
		cleanup.add(() => browser.required.destroy())
		await browser.required.connect()
		const version: unknown = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
		const endpoint = isRecord(version) ? version['webSocketDebuggerUrl'] : undefined
		if (!isString(endpoint)) throw new Error('Chromium reported no debugger URL')
		transport.value = new BrowserJourneyTransportRecorder(
			createWebSocketCDPTransport({ url: endpoint }),
		)
		const client = createCDPClient({ transport: transport.required })
		cleanup.add(() => client.close())
		await client.connect()
		context.value = new BrowserContext(client)
		cleanup.add(() => context.required.destroy())
	})
	beforeEach(async () => {
		page.value = await context.required.create({ url: fixtures.required.url('/form') })
		toolset.value = createBrowserToolset(page.required)
		await toolset.required.start()
	})
	afterEach(async () => {
		await toolset.required.destroy()
		await page.required.close()
	})
	afterAll(async () => {
		await cleanup.destroy()
	})

	// Audit repair 13
	it('loads and replays a file written by the published 0.0.26 store', async () => {
		const directory = createTempDirectory('reading-legacy-')
		try {
			mkdirSync(join(directory.path, 'legacy-ready'))
			writeFileSync(
				join(directory.path, 'legacy-ready', 'journey.json'),
				BROWSER_LEGACY_JOURNEY_JSON,
			)
			const store = createFileBrowserJourneyStore({ root: directory.path })
			expect(await store.get('legacy-ready')).toMatchObject({
				revision: 1,
				journey: { format: 1, name: 'legacy-ready' },
			})
			await toolset.required.destroy()
			toolset.value = createBrowserToolset(page.required, { journeys: { store } })
			await toolset.required.start()
			await page.required.evaluate(`document.body.innerHTML = '<p>Legacy ready</p>'`)
			const result = requireToolText(
				await toolset.required.tools.execute({
					id: 'legacy',
					name: 'replay',
					arguments: { journey: 'legacy-ready' },
				}),
			)
			expect(result).toContain('Replayed legacy-ready: 1 of 1 steps.')
			expect(result).toContain('Legacy ready')
		} finally {
			directory.destroy()
		}
	})
	// Audit repair 2
	it('budgets journey listings and consumes host notes before rendering', async () => {
		await toolset.required.destroy()
		const note = new BrowserFixtureValue('')
		const store = createInMemoryBrowserJourneyStore()
		await store.set({
			...createBrowserJourneyFixture([{ action: 'wait', arguments: { text: 'Ready' } }]),
			description: 'Material '.repeat(1000),
		})
		toolset.value = createBrowserToolset(page.required, {
			journeys: { store },
			notes: () => {
				const result = note.value
				note.value = ''
				return result
			},
		})
		await toolset.required.start()
		note.value = 'Recovered the browser. ' + 'Details '.repeat(1000)
		const result = requireToolText(
			await toolset.required.tools.execute({
				id: 'listing',
				name: 'journeys',
				arguments: { from: 1 },
			}),
		)
		expect(result).toContain('Recovered the browser.')
		expect(result.length).toBeLessThanOrEqual(4000)
		expect(result).toMatch(/call journeys with from \d+ for more\]$/)
		expect(await toolset.required.read()).not.toContain('Recovered the browser.')
	})
	it('bounds the complete saved journey and exposes an exact line continuation', async () => {
		await toolset.required.destroy()
		toolset.value = createBrowserToolset(page.required, {
			journeys: { store: createInMemoryBrowserJourneyStore() },
		})
		await toolset.required.start()
		await page.required.evaluate('document.body.innerHTML = "<button>Keep</button>"')
		await toolset.required.tools.execute({
			id: 'record',
			name: 'record',
			arguments: { journey: 'long-description' },
		})
		const [button] = await page.required.elements.find({ role: 'button', name: 'Keep' })
		await toolset.required.tools.execute({
			id: 'click',
			name: 'click',
			arguments: { ref: requireValue(button).reference },
		})
		const saved = requireToolText(
			await toolset.required.tools.execute({
				id: 'save',
				name: 'save',
				arguments: {
					description: 'A recorded journey with ordinary descriptive text. '.repeat(150),
				},
			}),
		)
		expect(saved.length).toBeLessThanOrEqual(BROWSER_TOOL_LIMIT)
		expect(saved).toMatch(/call journeys with from \d+ for more/)
		const from = Number(requireValue(/call journeys with from (\d+) for more/.exec(saved))[1])
		const continued = requireToolText(
			await toolset.required.tools.execute({
				id: 'continue',
				name: 'journeys',
				arguments: { from },
			}),
		)
		expect(continued).toContain(`\n${from}: `)
		expect(continued.length).toBeLessThanOrEqual(BROWSER_TOOL_LIMIT)
		const edited = requireToolText(
			await toolset.required.tools.execute({
				id: 'edit',
				name: 'edit',
				arguments: {
					journey: 'long-description',
					edits: [
						{
							operation: 'add',
							after: 's1',
							step: { action: 'wait', arguments: { text: 'Keep' } },
						},
					],
				},
			}),
		)
		expect(edited.length).toBeLessThanOrEqual(BROWSER_TOOL_LIMIT)
		expect(edited).toMatch(/call journeys with from \d+ for more/)
		const replay = requireToolText(
			await toolset.required.tools.execute({
				id: 'replay',
				name: 'replay',
				arguments: { journey: 'long-description' },
			}),
		)
		expect(replay.length).toBeLessThanOrEqual(BROWSER_TOOL_LIMIT)
		expect(replay).toContain('page ')
		const failure = await toolset.required.tools.execute({
			id: 'error',
			name: 'journeys',
			arguments: { from: 1, ['unknown'.repeat(1000)]: true },
		})
		expect(failure).toMatchObject({ success: false })
		expect(failure.success ? '' : failure.error).toHaveLength(BROWSER_TOOL_LIMIT)
	})

	describe('claim 3: changed markup and duplicate refusal', () => {
		it('replays by exact name after ids, classes, and order change, then refuses duplicates without input', async () => {
			await page.required.evaluate(
				`(() => { document.body.innerHTML = ${JSON.stringify(BROWSER_JOURNEY_TARGET_HTML.record)}; ${BROWSER_JOURNEY_TARGET_LOG} })()`,
			)
			const recorder = createBrowserRecorder(toolset.required)
			try {
				await recorder.start()
				const recorded = await toolset.required.follow('record', {
					action: 'click',
					arguments: {},
					target: { role: 'button', name: 'Delete' },
				})
				expect(recorded.outcome).toBe('done')
				await recorder.stop()
				const journey = recorder.journey({ name: 'delete-entry', description: 'Delete one entry' })
				expect(journey.steps[0]?.target).toMatchObject({
					role: 'button',
					name: 'Delete',
					reference: requireValue(recorded.target).reference,
				})
				await page.required.evaluate(
					`(() => { document.body.innerHTML = ${JSON.stringify(BROWSER_JOURNEY_TARGET_HTML.changed)}; ${BROWSER_JOURNEY_TARGET_LOG} })()`,
				)
				const changed = await createBrowserReplay(toolset.required, { journey }).execute()
				expect(changed.outcome).toBe('complete')
				expect(
					await page.required.evaluate('JSON.parse(document.body.dataset.journeyClicks)'),
				).toEqual([{ id: 'k1', trusted: true }])
				await page.required.evaluate(
					`(() => { document.body.innerHTML = ${JSON.stringify(BROWSER_JOURNEY_TARGET_HTML.duplicate)}; ${BROWSER_JOURNEY_TARGET_LOG} })()`,
				)
				transport.required.clear()
				const duplicate = await createBrowserReplay(toolset.required, { journey }).execute()
				expect(duplicate.outcome).toBe('stopped')
				expect(duplicate.steps[0]?.outcome).toBe('refused')
				expect(duplicate.steps[0]?.result).toContain('2 elements carry')
				expect(
					transport.required.sent.filter((frame) => frame.includes('Input.dispatchMouseEvent')),
				).toEqual([])
				expect(
					await page.required.evaluate('JSON.parse(document.body.dataset.journeyClicks)'),
				).toEqual([])
				await expect(
					toolset.required.follow('s1', {
						action: 'click',
						arguments: {},
						target: { role: 'button', name: 'Delete' },
					}),
				).rejects.toMatchObject({ code: 'JOURNEY_AMBIGUOUS' })
				expect(
					transport.required.sent.filter((frame) => frame.includes('Input.dispatchMouseEvent')),
				).toEqual([])
				const controls = await page.required.elements.find({ css: '#k1' })
				await controls[0]?.click()
				expect(
					transport.required.sent.some((frame) => frame.includes('Input.dispatchMouseEvent')),
				).toBe(true)
				expect(
					await page.required.evaluate('JSON.parse(document.body.dataset.journeyClicks)'),
				).toEqual([{ id: 'k1', trusted: true }])
			} finally {
				await recorder.destroy()
			}
		})
	})

	describe('claim 4: CSS evidence never resolves a target', () => {
		it('refuses an absent semantic name even when CSS uniquely matches a different control', async () => {
			await page.required.evaluate(
				`(() => { document.body.innerHTML = ${JSON.stringify(BROWSER_JOURNEY_TARGET_HTML.css)}; ${BROWSER_JOURNEY_TARGET_LOG} })()`,
			)
			expect(await page.required.elements.find({ css: '#cancel' })).toHaveLength(1)
			const target = { role: 'button', name: 'Submit order', css: '#cancel', reference: 'e1' }
			const journey = createBrowserJourneyFixture([{ action: 'click', arguments: {}, target }])
			transport.required.clear()
			await expect(
				toolset.required.follow('s1', { action: 'click', arguments: {}, target }),
			).rejects.toMatchObject({
				code: 'JOURNEY_TARGET',
			})
			const run = await createBrowserReplay(toolset.required, { journey }).execute()
			expect(run.outcome).toBe('stopped')
			expect(run.steps[0]?.result).toContain('no element carries')
			expect(
				transport.required.sent.filter((frame) => frame.includes('Input.dispatchMouseEvent')),
			).toEqual([])
			expect(
				transport.required.sent.filter((frame) => frame.includes('DOM.querySelectorAll')),
			).toEqual([])
			expect(
				await page.required.evaluate('JSON.parse(document.body.dataset.journeyClicks)'),
			).toEqual([])
			await toolset.required.follow('s2', {
				action: 'click',
				arguments: {},
				target: { role: 'button', name: 'Cancel' },
			})
			expect(
				transport.required.sent.some((frame) => frame.includes('Input.dispatchMouseEvent')),
			).toBe(true)
			expect(
				await page.required.evaluate('JSON.parse(document.body.dataset.journeyClicks)'),
			).toEqual([{ id: 'cancel', trusted: true }])
		})
	})
})

describe('compiled module equality', () => {
	const cleanup = createTeardown()
	const fixtures = new BrowserFixtureValue<FixtureServerInterface | undefined>(undefined)
	const context = new BrowserFixtureValue<BrowserContextInterface | undefined>(undefined)
	const stage = new BrowserFixtureValue<BrowserJourneyStageInterface | undefined>(undefined)
	const built = new BrowserFixtureValue<BrowserJourneyConnectionInterface | undefined>(undefined)

	// The generated module imports the built package through the stage's link and runs over a page
	// that package's own context opens, so the module's toolset and its page share one module
	// instance; the replay runs from the workspace source over a page of a second connection to the
	// same browser.
	beforeAll(async () => {
		fixtures.value = await createFixtureServer()
		cleanup.add(() => fixtures.required.destroy())
		const profile = createTempDirectory('journey-module-service-')
		cleanup.add(() => profile.destroy())
		const port = await reservePort()
		const browser = createBrowser({
			executable: requireSystemBrowser().executable,
			headless: true,
			profile: profile.path,
			args: SERVICE_BROWSER_ARGS,
			cdp: { port },
			timeout: 20_000,
		})
		cleanup.add(() => browser.destroy())
		await browser.connect()
		const version: unknown = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
		const endpoint = isRecord(version) ? version['webSocketDebuggerUrl'] : undefined
		if (!isString(endpoint)) throw new Error('Chromium reported no debugger URL')
		const client = createCDPClient({ transport: createWebSocketCDPTransport({ url: endpoint }) })
		cleanup.add(() => client.close())
		await client.connect()
		context.value = new BrowserContext(client)
		cleanup.add(() => context.required.destroy())
		stage.value = createBrowserJourneyStage()
		cleanup.add(() => stage.required.destroy())
		built.value = await stage.required.connect(endpoint)
		cleanup.add(() => built.required.destroy())
	})
	afterEach(async () => {
		for (const page of [...context.required.pages(), ...built.required.context.pages()].reverse())
			if (!page.closed) await page.close()
	})
	afterAll(async () => {
		await cleanup.destroy()
	})

	it.each(BROWSER_JOURNEY_MODULE_CASES)(
		'runs the generated module of a $name to the page outcome and the receipts of its replay',
		async (scenario) => {
			const script = compileBrowserJourney(scenario.journey)
			const plain = stage.required.load(`${scenario.journey.name}.js`, script.source)
			const recorded = stage.required.load(
				`${scenario.journey.name}.recorded.js`,
				instrumentBrowserJourneyModule(script.source),
			)
			const outcomes: Array<readonly unknown[]> = []
			const failures: unknown[] = []
			for (const module of [plain, recorded]) {
				const page = await openBrowserJourneyPage(
					built.required.context,
					fixtures.required.url(scenario.route),
					scenario.markup,
				)
				failures.push(
					await module.execute(page, scenario.inputs).then(
						() => undefined,
						(error: unknown) => error,
					),
				)
				outcomes.push(
					await readBrowserJourneyOutcome(built.required.context.pages(), page, scenario.state),
				)
			}
			const page = await openBrowserJourneyPage(
				context.required,
				fixtures.required.url(scenario.route),
				scenario.markup,
			)
			const toolset = createBrowserToolset(page)
			await toolset.start()
			const run = await createBrowserReplay(
				toolset,
				{ journey: scenario.journey },
				{ inputs: scenario.inputs },
			).execute()
			const replayed = await readBrowserJourneyOutcome(
				context.required.pages(),
				page,
				scenario.state,
			)
			await toolset.destroy()

			expect({
				outcome: run.outcome,
				receipts: run.steps.map((step) => maskBrowserReferences(step.result)),
			}).toStrictEqual({
				outcome: 'complete',
				receipts: recorded.receipts().map(maskBrowserReferences),
			})
			expect(replayed).toStrictEqual(scenario.outcome)
			expect(outcomes).toStrictEqual([replayed, replayed])
			expect(failures).toStrictEqual([undefined, undefined])
			expect(script.gaps).toStrictEqual([])
		},
	)

	it('refuses a generated module with a gap before its first step, leaving the click log empty as the replay does at preparation', async () => {
		const scenario = BROWSER_JOURNEY_GAP_CASE
		const script = compileBrowserJourney(scenario.journey)
		const url = fixtures.required.url(scenario.route)
		const module = stage.required.load(`${scenario.journey.name}.js`, script.source)
		const page = await openBrowserJourneyPage(built.required.context, url, scenario.markup)
		const failure = await module.execute(page, scenario.inputs).then(
			() => undefined,
			(error: unknown) => error,
		)
		const executed = await readBrowserJourneyOutcome(
			built.required.context.pages(),
			page,
			scenario.state,
		)
		const fresh = await openBrowserJourneyPage(context.required, url, scenario.markup)
		const toolset = createBrowserToolset(fresh)
		await toolset.start()
		const refusal = await createBrowserReplay(
			toolset,
			{ journey: scenario.journey },
			{ inputs: scenario.inputs },
		)
			.execute()
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		const refused = await readBrowserJourneyOutcome(context.required.pages(), fresh, scenario.state)
		await toolset.destroy()
		const control = stage.required.load(
			`${scenario.journey.name}.control.js`,
			instrumentBrowserJourneyModule(script.source.replace(/^\t+throw .*\n/mu, '')),
		)
		const clicked = await openBrowserJourneyPage(built.required.context, url, scenario.markup)
		await control.execute(clicked, scenario.inputs)

		expect(control.receipts(), 'the step calls the module emits around its gap').toHaveLength(2)
		expect(refused).toStrictEqual(scenario.outcome)
		expect(executed).toStrictEqual(refused)
		expect(script.gaps).toStrictEqual(['s2'])
		expect(failure).toMatchObject({
			message: 's2: the element is in a child frame; handle it here',
		})
		expect(refusal).toMatchObject({ code: 'JOURNEY_GAP' })
		expect(
			await readBrowserJourneyOutcome(built.required.context.pages(), clicked, scenario.state),
		).toStrictEqual([{ clicks: 'save:true submit:true', saved: 'yes' }])
	})

	it.each(BROWSER_JOURNEY_INPUT_CASES)(
		'refuses a generated module given a $name before its first step, leaving the click log empty as the replay does at preparation',
		async (scenario) => {
			const script = compileBrowserJourney(scenario.journey)
			const url = fixtures.required.url(scenario.route)
			const file = scenario.name.replaceAll(' ', '-')
			const module = stage.required.load(`${file}.js`, script.source)
			const page = await openBrowserJourneyPage(built.required.context, url, scenario.markup)
			const failure = await module.execute(page, scenario.inputs).then(
				() => undefined,
				(error: unknown) => error,
			)
			const executed = await readBrowserJourneyOutcome(
				built.required.context.pages(),
				page,
				scenario.state,
			)
			const fresh = await openBrowserJourneyPage(context.required, url, scenario.markup)
			const toolset = createBrowserToolset(fresh)
			await toolset.start()
			const refusal = await createBrowserReplay(
				toolset,
				{ journey: scenario.journey },
				{ inputs: scenario.inputs },
			)
				.execute()
				.then(
					() => undefined,
					(error: unknown) => error,
				)
			const refused = await readBrowserJourneyOutcome(
				context.required.pages(),
				fresh,
				scenario.state,
			)
			await toolset.destroy()
			const control = stage.required.load(
				`${file}.control.js`,
				script.source.replace(/^\t(?:for|if) .*\n/gmu, ''),
			)
			const clicked = await openBrowserJourneyPage(built.required.context, url, scenario.markup)
			const unchecked = await control.execute(clicked, scenario.inputs).then(
				() => undefined,
				(error: unknown) => error,
			)

			expect(refused).toStrictEqual(scenario.outcome)
			expect(executed).toStrictEqual(refused)
			expect(failure).toBeInstanceOf(Error)
			expect(failure).toMatchObject({ message: scenario.message })
			expect(refusal).toMatchObject({ code: scenario.code })
			expect(unchecked, 'the module without its input checks').not.toMatchObject({
				message: scenario.message,
			})
			expect(
				await readBrowserJourneyOutcome(built.required.context.pages(), clicked, scenario.state),
			).toStrictEqual([{ clicks: 'save:true', saved: 'yes' }])
		},
	)

	it('type-checks the TypeScript module of every journey against the built declarations and refuses a misspelled input', () => {
		const sources = Object.fromEntries(
			[
				...BROWSER_JOURNEY_MODULE_CASES,
				BROWSER_JOURNEY_GAP_CASE,
				...BROWSER_JOURNEY_INPUT_CASES,
			].map((scenario) => [
				`${scenario.journey.name}.ts`,
				compileBrowserJourney(scenario.journey, { language: 'typescript' }).source,
			]),
		)
		const misspelled = requireValue(sources['place-order.ts']).replace('inputs.name', 'inputs.nmae')

		expect(Object.keys(sources)).toStrictEqual([
			'place-order.ts',
			'choose-destination.ts',
			'book-delivery.ts',
			'delete-draft.ts',
			'like-details.ts',
			'save-draft.ts',
			'name-draft.ts',
			'retitle-draft.ts',
		])
		expect(stage.required.check(sources)).toStrictEqual([])
		expect(stage.required.check({ 'control.ts': misspelled })).toStrictEqual([
			expect.stringMatching(
				/^control\.ts\(\d+,\d+\): error TS2339: Property 'nmae' does not exist/u,
			),
		])
	})
})

describe('journey replay coordination, preparation, tools, and secrecy', () => {
	const cleanup = createTeardown()
	const pages: BrowserPageInterface[] = []
	const toolsets: BrowserToolsetInterface[] = []
	const fixtures = new BrowserFixtureValue<FixtureServerInterface | undefined>(undefined)
	const context = new BrowserFixtureValue<BrowserContextInterface | undefined>(undefined)
	const transport = new BrowserFixtureValue<BrowserJourneyTransportRecorder | undefined>(undefined)

	beforeAll(async () => {
		fixtures.value = await createFixtureServer()
		cleanup.add(() => fixtures.required.destroy())
		const profile = createTempDirectory('journey-claims-service-')
		cleanup.add(() => profile.destroy())
		const port = await reservePort()
		const browser = createBrowser({
			executable: requireSystemBrowser().executable,
			headless: true,
			profile: profile.path,
			args: SERVICE_BROWSER_ARGS,
			cdp: { port },
			timeout: 20_000,
		})
		cleanup.add(() => browser.destroy())
		await browser.connect()
		const version: unknown = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
		const endpoint = isRecord(version) ? version['webSocketDebuggerUrl'] : undefined
		if (!isString(endpoint)) throw new Error('Chromium reported no debugger URL')
		transport.value = new BrowserJourneyTransportRecorder(
			createWebSocketCDPTransport({ url: endpoint }),
		)
		const client = createCDPClient({ transport: transport.required })
		cleanup.add(() => client.close())
		await client.connect()
		context.value = new BrowserContext(client)
		cleanup.add(() => context.required.destroy())
	})
	afterEach(async () => {
		for (const toolset of toolsets.splice(0)) await toolset.destroy()
		for (const page of pages.splice(0)) if (!page.closed) await page.close()
	})
	afterAll(async () => {
		await cleanup.destroy()
	})

	describe('claim 6: a replay hold admits only its own actions', () => {
		it('refuses a foreign click, dialog, and adopted page tool while read and wait pass, after an action admitted before the hold completes first', async () => {
			const page = await context.required.create({ url: fixtures.required.url('/confirm') })
			pages.push(page)
			const invoked = createRecorder<[]>()
			const source = createToolManager()
			source.add(createTool({ name: 'checkout', execute: invoked.handler }))
			const toolset = createBrowserToolset(page, {
				context: context.required,
				source: {
					adopt: async () => source.tools(),
					emitter: new Emitter<BrowserToolSourceEventMap>(),
				},
			})
			toolsets.push(toolset)
			await toolset.start()
			const events: string[] = []
			const dialogs: Array<Promise<BrowserToolsetResult>> = []
			toolset.emitter.on('hold', (name) => events.push(`hold ${name}`))
			toolset.emitter.on('release', (name) => events.push(`release ${name}`))
			toolset.emitter.on('action', (action) => {
				events.push(`${action.action} ${action.outcome}`)
				// The dialog is open only between the replay's interrupted click and its dialog step, so
				// the foreign answer is sent from the action event itself.
				if (action.outcome === 'interrupted')
					dialogs.push(
						toolset.execute({ id: 'foreign', name: 'dialog', arguments: { accept: false } }),
					)
			})
			const keep = await requireBrowserJourneyElement(page, { role: 'button', name: 'Keep' })
			const reached = Promise.withResolvers<void>()
			const replay = createBrowserReplay(
				toolset,
				{ journey: BROWSER_JOURNEY_HOLD_JOURNEY },
				{
					on: {
						step: (step) => {
							if (step.id === 's2') reached.resolve()
						},
					},
				},
			)
			const early = toolset.execute({
				id: 'early',
				name: 'click',
				arguments: { ref: keep.reference },
			})
			const running = replay.execute()
			await reached.promise
			const refused = [
				await toolset.tools.execute({
					id: 'click',
					name: 'click',
					arguments: { ref: keep.reference },
				}),
				await toolset.tools.execute({
					id: 'checkout',
					name: 'checkout',
					arguments: { search: 'the cart' },
				}),
			]
			const passed = [
				await toolset.tools.execute({
					id: 'reading',
					name: 'read',
					arguments: { from: 1, search: 'drafts' },
				}),
				await toolset.tools.execute({
					id: 'read',
					name: 'read',
					arguments: { from: 1, search: 'drafts' },
				}),
				await toolset.tools.execute({ id: 'wait', name: 'wait', arguments: { text: 'Drafts' } }),
			]
			await page.evaluate(
				`document.querySelector('main').insertAdjacentHTML('beforeend', '<p>Draft deleted</p>')`,
			)
			const run = await running
			const busy = 'The toolset is replaying delete-draft until it finishes; call read.'

			expect((await early).action?.outcome).toBe('done')
			expect(events.slice(0, 5)).toEqual([
				'click done',
				'hold delete-draft',
				'click interrupted',
				'dialog refused',
				'dialog done',
			])
			expect(events.at(-1)).toBe('release delete-draft')
			expect(await Promise.all(dialogs)).toMatchObject([
				{ result: { success: false, error: busy }, action: { outcome: 'refused' } },
			])
			expect(refused).toMatchObject([
				{ success: false, error: busy },
				{ success: false, error: busy },
			])
			expect(passed.map((result) => result.success)).toEqual([true, true, true])
			expect(requireToolText(passed[2])).toContain('"Drafts" is on the page.\n\npage ')
			expect(invoked.count).toBe(0)
			expect(run.outcome).toBe('complete')
			expect(run.steps.map((step) => step.outcome)).toEqual(['interrupted', 'done', 'done'])
			expect(await page.evaluate('document.body.dataset.answer')).toBe('true')
			expect(await page.evaluate('document.body.dataset.kept')).toBe('1')
		})

		it('releases the hold when an abort lands during a held input and runs no following action', async () => {
			const page = await context.required.create({ url: fixtures.required.url('/confirm') })
			pages.push(page)
			await page.evaluate(
				`document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(BROWSER_JOURNEY_SLOW_HTML)})`,
			)
			const toolset = createBrowserToolset(page)
			toolsets.push(toolset)
			await toolset.start()
			const released = createRecorder<[name: string]>()
			toolset.emitter.on('release', released.handler)
			const controller = new AbortController()
			transport.required.clear()
			const running = createBrowserReplay(toolset, {
				journey: BROWSER_JOURNEY_ABORT_JOURNEY,
			}).execute({ signal: controller.signal })
			await waitForCondition(
				'the replay sent the release of its slow click',
				() => transport.required.sent.some((frame) => frame.includes('"mouseReleased"')),
				{ budget: 10_000, interval: 5 },
			)
			controller.abort()
			const run = await running

			expect(run.outcome).toBe('aborted')
			expect(run.steps.map((step) => step.id)).toEqual(['s1'])
			expect(released.calls).toEqual([['keep-draft']])
			expect(await page.evaluate('document.body.dataset.slow')).toBe('done')
			expect(await page.evaluate('document.body.dataset.kept ?? "none"')).toBe('none')
			const keep = await requireBrowserJourneyElement(page, { role: 'button', name: 'Keep' })
			const after = await toolset.execute({
				id: 'after',
				name: 'click',
				arguments: { ref: keep.reference },
			})
			expect(after.action?.outcome).toBe('done')
			expect(await page.evaluate('document.body.dataset.kept')).toBe('1')
		})
	})

	describe('claim 7: a wait that times out stops the run', () => {
		it('records an exit check, replays it, and stops when dismissal leaves the toast', async () => {
			const store = createInMemoryBrowserJourneyStore()
			const recordingPage = await context.required.create({ url: fixtures.required.url('/form') })
			pages.push(recordingPage)
			const recording = createBrowserToolset(recordingPage, { journeys: { store } })
			toolsets.push(recording)
			await recordingPage.evaluate(
				`document.body.innerHTML = ${JSON.stringify('<p id="toast">Saved to drafts</p><button onclick="document.getElementById(\'toast\').remove()">Dismiss</button>')}`,
			)
			await recording.start()
			requireToolText(
				await recording.tools.execute({
					id: 'record',
					name: 'record',
					arguments: { journey: 'dismiss-toast' },
				}),
			)
			requireToolText(
				await recording.tools.execute({
					id: 'appear',
					name: 'wait',
					arguments: { text: 'Saved to drafts' },
				}),
			)
			const dismiss = await requireBrowserJourneyElement(recordingPage, {
				role: 'button',
				name: 'Dismiss',
			})
			requireToolText(
				await recording.tools.execute({
					id: 'dismiss',
					name: 'click',
					arguments: { ref: dismiss.reference },
				}),
			)
			requireToolText(
				await recording.tools.execute({
					id: 'gone',
					name: 'wait',
					arguments: { text: 'Saved to drafts', absent: true, timeout: 1 },
				}),
			)
			const saved = requireToolText(
				await recording.tools.execute({
					id: 'save',
					name: 'save',
					arguments: { description: 'Dismiss the toast and check its exit' },
				}),
			)
			expect(saved).toContain('s3 wait "Saved to drafts", absent')
			const journey = requireValue(await store.get('dismiss-toast')).journey
			for (const removes of [true, false]) {
				const fresh = await context.required.create({ url: fixtures.required.url('/form') })
				pages.push(fresh)
				await fresh.evaluate(
					`document.body.innerHTML = ${JSON.stringify(`<p id="toast">Saved to drafts</p><button${removes ? ' onclick="document.getElementById(\'toast\').remove()"' : ''}>Dismiss</button>`)}`,
				)
				const replaying = createBrowserToolset(fresh)
				toolsets.push(replaying)
				await replaying.start()
				const run = await createBrowserReplay(replaying, { journey }).execute()
				expect(run.outcome).toBe(removes ? 'complete' : 'stopped')
				expect(run.steps.map((step) => [step.id, step.outcome])).toEqual([
					['s1', 'done'],
					['s2', 'done'],
					['s3', removes ? 'done' : 'timeout'],
				])
				expect(run.steps[2]?.result).toBe(
					removes
						? '"Saved to drafts" is not on the page.'
						: '"Saved to drafts" is still on the page after 1 s.',
				)
			}
		})
		it('stops at a wait whose text never appears with outcome timeout and the direct receipt, and sends no following input', async () => {
			const page = await context.required.create({ url: fixtures.required.url('/form') })
			pages.push(page)
			const toolset = createBrowserToolset(page)
			toolsets.push(toolset)
			await toolset.start()
			// Both observations wait for text the fixture never inserts; their deadlines can overlap.
			const [directResult, run] = await Promise.all([
				toolset.tools.execute({
					id: 'direct',
					name: 'wait',
					arguments: { text: 'Order shipped' },
				}),
				createBrowserReplay(toolset, {
					journey: BROWSER_JOURNEY_TIMEOUT_JOURNEY,
				}).execute(),
			])
			const direct = requireToolText(directResult)
			const control = await context.required.create({ url: fixtures.required.url('/form') })
			pages.push(control)
			const controlled = createBrowserToolset(control)
			toolsets.push(controlled)
			await controlled.start()
			const completed = await createBrowserReplay(controlled, {
				journey: BROWSER_JOURNEY_TIMEOUT_CONTROL,
			}).execute()

			expect(direct).toContain('"Order shipped" did not appear within 5 s.\n\npage ')
			expect(run.outcome).toBe('stopped')
			expect(run.steps.map((step) => [step.id, step.outcome])).toEqual([
				['s1', 'done'],
				['s2', 'timeout'],
			])
			expect(run.steps[1]?.result).toBe(direct.split('\n')[0])
			expect(renderBrowserRun(run).split('\n')[0]).toBe(
				'Replay of review-draft stopped at s2 of 3: "Order shipped" did not appear within 5 s.',
			)
			expect(await page.evaluate('document.body.dataset.clicks')).toBe('save:true')
			expect(await page.evaluate('location.pathname')).toBe('/form')
			expect(completed.outcome).toBe('complete')
			expect(await control.evaluate('document.body.dataset.clicks')).toBe('save:true review:true')
			expect(await control.evaluate('location.pathname')).toBe('/form/review')
		})
	})

	describe('claim 8: preparation refuses before any side effect', () => {
		it.each(BROWSER_JOURNEY_PREPARATION_CASES)(
			'refuses $name with the page event counter at zero and no run stored',
			async (scenario) => {
				const root = createTempDirectory('journey-runs-service-')
				cleanup.add(() => root.destroy())
				const runs = createFileBrowserRunStore({ root: root.path })
				const page = await context.required.create({ url: fixtures.required.url('/form') })
				pages.push(page)
				await page.evaluate(BROWSER_JOURNEY_EVENT_COUNTER)
				const toolset = createBrowserToolset(page)
				toolsets.push(toolset)
				await toolset.start()
				transport.required.clear()
				const refusal = await createBrowserReplay(
					toolset,
					{ journey: scenario.journey },
					{ inputs: scenario.inputs, runs },
				)
					.execute()
					.then(
						() => undefined,
						(error: unknown) => error,
					)

				expect(refusal).toMatchObject({ code: scenario.code })
				expect(await page.evaluate('document.body.dataset.events')).toBe('0')
				expect(transport.required.sent.filter((frame) => frame.includes('Input.dispatch'))).toEqual(
					[],
				)
				expect(await runs.list(scenario.journey.name)).toEqual({
					entries: [],
					truncated: false,
					faults: [],
				})
				expect(root.names()).toEqual([])
			},
		)

		it('stores the run of the same journey given its input, and the counter moves (control)', async () => {
			const root = createTempDirectory('journey-runs-service-')
			cleanup.add(() => root.destroy())
			const runs = createFileBrowserRunStore({ root: root.path })
			const page = await context.required.create({ url: fixtures.required.url('/form') })
			pages.push(page)
			await page.evaluate(BROWSER_JOURNEY_EVENT_COUNTER)
			const toolset = createBrowserToolset(page)
			toolsets.push(toolset)
			await toolset.start()
			const run = await createBrowserReplay(
				toolset,
				{ journey: BROWSER_JOURNEY_PREPARED_JOURNEY },
				{ inputs: { name: 'Grace' }, runs },
			).execute()

			expect(run.outcome).toBe('complete')
			expect(Number(await page.evaluate('document.body.dataset.events'))).toBeGreaterThan(0)
			expect((await runs.list('name-draft')).entries.map((entry) => entry.id)).toEqual([run.id])
		})

		it('refuses a press in the DOM placement before any event, and keeps the executed prefix of a live refusal at s3', async () => {
			requireDocumentBundle()
			const page = await context.required.create({ url: fixtures.required.url('/document') })
			pages.push(page)
			await requireDocumentToolset(page)
			await page.evaluate(BROWSER_JOURNEY_EVENT_COUNTER)
			const refused = await page.evaluate(
				`import('/dist/src/core/index.js').then(async ({ createBrowserReplay, createInMemoryBrowserRunStore }) => {
					const runs = createInMemoryBrowserRunStore()
					const refusal = await createBrowserReplay(documentToolset, { journey: ${JSON.stringify(BROWSER_JOURNEY_PRESS_JOURNEY)} }, { runs }).execute().then(() => undefined, (error) => ({ code: error.code, message: error.message }))
					return { refusal, events: document.body.dataset.events, stored: (await runs.list('wrap-press')).entries.length }
				})`,
			)
			const live = await page.evaluate(
				`import('/dist/src/core/index.js').then(async ({ createBrowserReplay, createInMemoryBrowserRunStore }) => {
					const runs = createInMemoryBrowserRunStore()
					const run = await createBrowserReplay(documentToolset, { journey: ${JSON.stringify(BROWSER_JOURNEY_PREFIX_JOURNEY)} }, { runs }).execute()
					return {
						outcome: run.outcome,
						steps: run.steps.map((step) => [step.id, step.outcome]),
						result: run.steps[2]?.result,
						stored: (await runs.list('wrap-gift')).entries.length,
						wrapped: document.getElementById('wrap').checked,
						message: document.getElementById('message').value,
						trusted: document.body.dataset.trusted,
					}
				})`,
			)

			expect(refused).toEqual({
				refusal: {
					code: 'JOURNEY_PLACEMENT',
					message: 'Step s2 cannot execute press in this placement.',
				},
				events: '0',
				stored: 0,
			})
			expect(live).toEqual({
				outcome: 'stopped',
				steps: [
					['s1', 'done'],
					['s2', 'done'],
					['s3', 'refused'],
				],
				result:
					'Step s3 names button "Wrap all", which no element carries; call edit to remove or replace s3.',
				stored: 1,
				wrapped: true,
				message: 'Ribbon',
				trusted: 'false',
			})
		})
	})

	describe('claim 9: the journey tools over the file stores', () => {
		it('records, saves, lists, edits with a ref from the current view, and refuses a stale edit after a concurrent set, each result as the design states', async () => {
			const root = createTempDirectory('journey-store-service-')
			cleanup.add(() => root.destroy())
			const files = createFileBrowserJourneyStore({ root: root.path })
			const writer = createFileBrowserJourneyStore({ root: root.path })
			const concurrent = new BrowserFixtureValue(false)
			const store = createBrowserConcurrentJourneyStore(files, writer, concurrent)
			const page = await context.required.create({ url: fixtures.required.url('/form') })
			pages.push(page)
			const toolset = createBrowserToolset(page, {
				journeys: { store, runs: createFileBrowserRunStore({ root: root.path }) },
			})
			toolsets.push(toolset)
			await toolset.start()
			const recording = requireToolText(
				await toolset.tools.execute({
					id: 'record',
					name: 'record',
					arguments: { journey: 'save-delivery' },
				}),
			)
			const view = requireToolText(
				await toolset.tools.execute({
					id: 'reading',
					name: 'read',
					arguments: { from: 1 },
				}),
			)
			requireToolText(
				await toolset.tools.execute({
					id: 'click',
					name: 'click',
					arguments: { ref: requireOutlineReference(view, 'button', 'Save draft') },
				}),
			)
			requireToolText(
				await toolset.tools.execute({
					id: 'type',
					name: 'type',
					arguments: { ref: requireOutlineReference(view, 'textbox', 'Name'), text: 'Grace' },
				}),
			)
			const saved = requireToolText(
				await toolset.tools.execute({
					id: 'save',
					name: 'save',
					arguments: { description: 'Save the delivery draft' },
				}),
			)
			const listed = requireToolText(
				await toolset.tools.execute({
					id: 'journeys',
					name: 'journeys',
					arguments: { from: 1 },
				}),
			)
			const current = requireToolText(
				await toolset.tools.execute({
					id: 'reading',
					name: 'read',
					arguments: { from: 1 },
				}),
			)
			const review = requireOutlineReference(current, 'button', 'Review')
			const edited = requireToolText(
				await toolset.tools.execute({
					id: 'edit',
					name: 'edit',
					arguments: {
						journey: 'save-delivery',
						edits: [
							{
								operation: 'add',
								step: { action: 'click', arguments: {}, ref: review },
								after: 's2',
							},
						],
					},
				}),
			)
			const added: unknown = JSON.parse(requireValue(root.read('save-delivery/journey.json')))
			concurrent.value = true
			const stale = await toolset.tools.execute({
				id: 'stale',
				name: 'edit',
				arguments: {
					journey: 'save-delivery',
					edits: [{ operation: 'update', id: 's2', arguments: { text: 'Ada' } }],
				},
			})
			const kept = await writer.get('save-delivery')
			const listing = [
				`save-delivery "Save the delivery draft" starts at ${fixtures.required.url('/form')}`,
				's1 click button "Save draft"',
				's2 type "Grace" into textbox "Name"',
			].join('\n')

			expect(recording).toBe(
				`Recording save-delivery; each action you take is a step; call save when it is done.\n\n${view}`,
			)
			expect(saved).toBe(
				`Saved save-delivery with 2 steps.\n${listing
					.split('\n')
					.map((line, index) => `${index + 1}: ${line}`)
					.join('\n')}\n[lines 1–3 of 3; the whole listing]`,
			)
			expect(listed).toBe(
				`journeys (3 lines)\n${listing
					.split('\n')
					.map((line, index) => `${index + 1}: ${line}`)
					.join('\n')}\n[lines 1–3 of 3; the whole listing]`,
			)
			expect(edited).toBe(
				`Edited save-delivery.\n${listing
					.split('\n')
					.map((line, index) => `${index + 1}: ${line}`)
					.join('\n')}\n4: s3 click button "Review"\n[lines 1–4 of 4; the whole listing]`,
			)
			expect(added).toMatchObject({
				revision: 2,
				journey: {
					next: 4,
					steps: [
						{ id: 's1' },
						{ id: 's2' },
						{
							id: 's3',
							action: 'click',
							target: { role: 'button', name: 'Review', reference: review },
						},
					],
				},
			})
			expect(stale).toMatchObject({
				success: false,
				error: 'Journey save-delivery changed since you read it; call journeys, then edit again.',
			})
			expect(kept?.revision).toBe(3)
			expect(kept?.journey.steps[1]?.arguments).toEqual({ text: 'Grace' })
		})
	})

	describe('claim 13: a secret stays out of every artifact', () => {
		it('records a secret through the type tool, saves, lists, and replays it with the secret as an input, and no artifact carries the value or its first four characters', async () => {
			const root = createTempDirectory('journey-secret-service-')
			cleanup.add(() => root.destroy())
			const store = createFileBrowserJourneyStore({ root: root.path })
			const page = await openBrowserJourneyPage(
				context.required,
				fixtures.required.url('/form'),
				BROWSER_JOURNEY_PASSWORD_HTML,
			)
			pages.push(page)
			const toolset = createBrowserToolset(page, {
				journeys: { store, runs: createFileBrowserRunStore({ root: root.path }) },
			})
			toolsets.push(toolset)
			const actions: BrowserAction[] = []
			toolset.emitter.on('action', (action) => actions.push(action))
			await toolset.start()
			const receipts = [
				requireToolText(
					await toolset.tools.execute({
						id: 'record',
						name: 'record',
						arguments: { journey: 'sign-in' },
					}),
				),
			]
			const view = requireToolText(
				await toolset.tools.execute({
					id: 'reading',
					name: 'read',
					arguments: { from: 1, search: 'sign in' },
				}),
			)
			receipts.push(
				view,
				requireToolText(
					await toolset.tools.execute({
						id: 'type',
						name: 'type',
						arguments: {
							ref: requireOutlineReference(view, 'textbox', 'Password'),
							text: BROWSER_JOURNEY_SECRET,
							secret: true,
						},
					}),
				),
				requireToolText(
					await toolset.tools.execute({
						id: 'click',
						name: 'click',
						arguments: { ref: requireOutlineReference(view, 'button', 'Sign in') },
					}),
				),
			)
			const recorded = await page.evaluate('document.body.dataset.signed')
			const saved = requireToolText(
				await toolset.tools.execute({
					id: 'save',
					name: 'save',
					arguments: { description: 'Sign in with the password' },
				}),
			)
			const listed = requireToolText(
				await toolset.tools.execute({
					id: 'journeys',
					name: 'journeys',
					arguments: { from: 1 },
				}),
			)
			await page.evaluate(
				`(() => { delete document.body.dataset.signed; document.querySelector('main').innerHTML = ${JSON.stringify(BROWSER_JOURNEY_PASSWORD_HTML)} })()`,
			)
			const rendered = requireToolText(
				await toolset.tools.execute({
					id: 'replay',
					name: 'replay',
					arguments: { journey: 'sign-in', inputs: { password: BROWSER_JOURNEY_SECRET } },
				}),
			)
			const replayed = await page.evaluate('document.body.dataset.signed')
			const ids = root.names('sign-in/runs')
			const directory = `sign-in/runs/${requireValue(ids[0])}`
			const runFile = requireValue(root.read(`${directory}/run.json`))
			const journeyFile = requireValue(root.read('sign-in/journey.json'))
			const run: unknown = JSON.parse(runFile)
			const journey = requireValue(await store.get('sign-in')).journey
			const modules = [
				compileBrowserJourney(journey).source,
				compileBrowserJourney(journey, { language: 'typescript' }).source,
			]
			const listing = [
				`sign-in "Sign in with the password" starts at ${fixtures.required.url('/form')} (parameters: password (secret))`,
				's1 type (secret) as password into textbox "Password"',
				's2 click button "Sign in"',
			].join('\n')
			const artifacts = {
				journeyFile,
				runFile,
				saved,
				listed,
				rendered,
				receipts: receipts.join('\n'),
				actions: JSON.stringify(actions),
				modules: modules.join('\n'),
			}

			expect(recorded).toBe(String(BROWSER_JOURNEY_SECRET.length))
			expect(replayed).toBe(String(BROWSER_JOURNEY_SECRET.length))
			expect(saved).toBe(
				`Saved sign-in with 2 steps.\n${listing
					.split('\n')
					.map((line, index) => `${index + 1}: ${line}`)
					.join('\n')}\n[lines 1–3 of 3; the whole listing]`,
			)
			expect(listed).toBe(
				`journeys (3 lines)\n${listing
					.split('\n')
					.map((line, index) => `${index + 1}: ${line}`)
					.join('\n')}\n[lines 1–3 of 3; the whole listing]`,
			)
			expect(maskBrowserReferences(rendered).split('\n').slice(0, 3)).toEqual([
				'Replayed sign-in: 2 of 2 steps.',
				's1 Typed a secret into textbox "Password" [ref=e#].',
				's2 Clicked button "Sign in" [ref=e#].',
			])
			expect(journey.parameters).toEqual({ password: { secret: true } })
			expect(ids).toHaveLength(1)
			expect(root.names(directory)).toEqual(['run.json'])
			expect(run).toMatchObject({ outcome: 'complete', inputs: {} })
			expect(isRecord(run) && 'output' in run).toBe(false)
			expect(runFile.includes('"capture"')).toBe(false)
			expect(actions.filter((action) => action.secret === true)).toHaveLength(2)
			for (const fragment of [BROWSER_JOURNEY_SECRET, BROWSER_JOURNEY_SECRET.slice(0, 4)])
				expect(
					Object.entries(artifacts)
						.filter(([, text]) => text.includes(fragment))
						.map(([name]) => name),
				).toEqual([])
		})
	})
})

describe('claim 5: a one-step replay agrees with a direct call for every native action', () => {
	const cleanup = createTeardown()
	const pages: BrowserPageInterface[] = []
	const toolsets: BrowserToolsetInterface[] = []
	const contexts: BrowserContextInterface[] = []
	const fixtures = new BrowserFixtureValue<FixtureServerInterface | undefined>(undefined)
	const browser = new BrowserFixtureValue<BrowserInterface | undefined>(undefined)

	beforeAll(async () => {
		fixtures.value = await createFixtureServer()
		cleanup.add(() => fixtures.required.destroy())
		const profile = createTempDirectory('journey-equality-service-')
		cleanup.add(() => profile.destroy())
		browser.value = createBrowser({
			executable: requireSystemBrowser().executable,
			headless: true,
			profile: profile.path,
			args: SERVICE_BROWSER_ARGS,
			cdp: { port: await reservePort() },
			timeout: 20_000,
		})
		cleanup.add(() => browser.required.destroy())
		await browser.required.connect()
	})
	afterEach(async () => {
		for (const toolset of toolsets.splice(0)) await toolset.destroy()
		for (const page of pages.splice(0)) if (!page.closed) await page.close()
		for (const context of contexts.splice(0)) await context.destroy()
	})
	afterAll(async () => {
		await cleanup.destroy()
	})

	it.each(BROWSER_JOURNEY_SERVICE_CASES)(
		'replays $name to the outcome, stage, reason, and receipt of a direct tools.execute on a second fresh page',
		async (scenario) => {
			const journey = createBrowserJourneyServiceJourney(scenario, (path) =>
				fixtures.required.url(path),
			)
			const step = requireValue(journey.steps[0])
			const replayed = await browser.required.create({ url: fixtures.required.url(scenario.route) })
			pages.push(replayed)
			const replaying = createBrowserToolset(replayed)
			toolsets.push(replaying)
			await replaying.start()
			const run = await createBrowserReplay(replaying, { journey }).execute()
			const page = await browser.required.create({ url: fixtures.required.url(scenario.route) })
			pages.push(page)
			const toolset = createBrowserToolset(page)
			toolsets.push(toolset)
			const actions: BrowserAction[] = []
			toolset.emitter.on('action', (action) => actions.push(action))
			await toolset.start()
			const target =
				'target' in scenario ? await requireBrowserJourneyElement(page, scenario.target) : undefined
			const text = requireToolText(
				await toolset.tools.execute({
					id: step.id,
					name: step.action,
					arguments:
						target === undefined ? step.arguments : { ...step.arguments, ref: target.reference },
				}),
			)
			const direct = requireValue(actions[0])

			expect(actions).toHaveLength(1)
			expect(run.outcome).toBe('complete')
			expect(run.steps).toHaveLength(1)
			expect({
				outcome: run.steps[0]?.outcome,
				stage: run.steps[0]?.stage,
				reason: run.steps[0]?.reason,
				result: maskBrowserReferences(run.steps[0]?.result ?? ''),
			}).toStrictEqual({
				outcome: 'done',
				stage: direct.stage,
				reason: direct.reason,
				result: maskBrowserReferences(direct.receipt),
			})
			expect(maskBrowserReferences(text)).toContain(maskBrowserReferences(direct.receipt))
		},
	)

	it.each(BROWSER_JOURNEY_SEQUENCE_CASES)(
		'replays the $name step by step to the outcome, stage, reason, and receipt of direct tools.execute calls in a second fresh context',
		async (scenario) => {
			const journey = createBrowserJourneySequenceJourney(scenario, (path) =>
				fixtures.required.url(path),
			)
			const opened: Array<{ page: BrowserPageInterface; toolset: BrowserToolsetInterface }> = []
			while (opened.length < 2) {
				const context = await browser.required.isolate()
				contexts.push(context)
				const page = await context.create({ url: fixtures.required.url(scenario.route) })
				for (const tab of scenario.tabs) await context.create({ url: fixtures.required.url(tab) })
				const toolset = createBrowserToolset(page, { context })
				toolsets.push(toolset)
				await toolset.start()
				opened.push({ page, toolset })
			}
			const [replaying, direct] = opened
			if (replaying === undefined || direct === undefined)
				throw new Error('The proof opened no second context')
			const run = await createBrowserReplay(replaying.toolset, { journey }).execute()
			const actions: BrowserAction[] = []
			direct.toolset.emitter.on('action', (action) => actions.push(action))
			for (const [index, step] of journey.steps.entries()) {
				const name = step.target?.name
				const target =
					step.target === undefined || !isString(name)
						? undefined
						: await requireBrowserJourneyElement(direct.page, { role: step.target.role, name })
				const call = requireValue(scenario.calls[index])
				await direct.toolset.tools.execute({
					id: step.id,
					name: step.action,
					arguments: target === undefined ? call : { ...call, ref: target.reference },
				})
			}

			expect(run.outcome).toBe('complete')
			expect(actions.map((action) => action.outcome)).toStrictEqual(scenario.outcomes)
			expect(
				run.steps.map((step) => ({
					outcome: step.outcome,
					stage: step.stage,
					reason: step.reason,
					result: maskBrowserReferences(step.result),
				})),
			).toStrictEqual(
				actions.map((action) => ({
					outcome: action.outcome,
					stage: action.stage,
					reason: action.reason,
					result: maskBrowserReferences(action.receipt),
				})),
			)
		},
	)
})
