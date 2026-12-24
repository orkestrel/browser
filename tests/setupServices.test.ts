import type { BrowserOutlineNode } from '@src/core'
import type { MCPMessageTransportEventMap } from '@orkestrel/mcp'
import { Emitter } from '@orkestrel/emitter'
import { renderBrowserLine } from '@src/core'
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BROWSER_TOOL_DEADLINE_NOTE, renderBrowserOutline } from '@src/core'
import { attempt, isString } from '@orkestrel/contract'
import { createTool, createToolManager } from '@orkestrel/tool'
import { createScratch } from '@orkestrel/test/server'
import { createCDPTestServer, createBrowseFixture, waitForProcessExit } from './setupServer.js'
import { BROWSER_SERVER_RECORD } from '@src/server'
import { requireValue } from '@orkestrel/test'
import * as setupServices from './setupServices.js'
import { createServer } from 'node:http'
import { createMCPLegacy, createMCPServer, createMCPClient } from '@orkestrel/mcp'
import { createLoopback } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import {
	acquireHolder,
	BROWSE_RECORD_BLOCKS,
	BrowseLauncher,
	BrowserServiceSkip,
	callContextTool,
	callHolderServer,
	collectOutlineEntries,
	collectOutlinePairs,
	ContextFixture,
	createDocumentFailureProbe,
	createDocumentReadinessProbe,
	createEagerBrowseChild,
	downloadContextFile,
	extractOutlineReferences,
	extractOutlineRows,
	findHolderProfile,
	handleServiceWorkerFixture,
	inspectHolderContext,
	maskBrowserReferences,
	matchesToolReceipt,
	openHolderServer,
	parseProtocolDomains,
	readContextFolders,
	recordHolderJourney,
	REGISTRY_ABSENT_REASON,
	requireCacheRestore,
	requireDocumentToolset,
	requireOutlineReference,
	requireSystemBrowser,
	requireToolText,
	resolveServiceEngine,
	scanServiceSkips,
	SERVICE_BROWSER_ARGS,
	SERVICE_CHANGED_NOTE,
	SERVICE_ENGINE_ENV_KEY,
	SERVICE_REGISTRY_ARGS,
} from './setupServices.js'

const SERVICE_DIRECTORY = fileURLToPath(new URL('services/chromium/', import.meta.url))

describe('eager browse service fixtures', () => {
	it('records real Browser connections independently of browser availability', async () => {
		const peer = await createCDPTestServer()
		const launcher = new BrowseLauncher()
		const options = { cdp: { endpoint: peer.endpoint } }
		const browser = launcher.launch(options)
		try {
			expect(launcher.connections).toEqual([])
			await browser.connect()
			expect(launcher.browsers).toEqual([browser])
			expect(launcher.connections).toEqual([{ pid: browser.pid, endpoint: peer.endpoint, options }])
		} finally {
			await browser.destroy()
			await peer.close()
		}
	})
	it('loads the source server in its child and reports the missing executable', async () => {
		const scratch = createScratch()
		const child = createEagerBrowseChild(scratch.path, join(scratch.path, 'absent-browser.exe'))
		try {
			await child.ending
			expect(child.stderr).toContain('ENOENT')
			expect(child.lines).not.toContain('ready')
		} finally {
			await child.destroy()
			scratch.destroy()
		}
	})
	it.each(BROWSE_RECORD_BLOCKS)('makes record obstruction %s refuse a warm', async (blocked) => {
		const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
			stdio: ['pipe', 'ignore', 'ignore'],
			windowsHide: true,
		})
		const pid = requireValue(child.pid, 'owned record process')
		const fixture = createBrowseFixture(
			{
				pool: {
					launch: (options) => {
						mkdirSync(join(requireValue(options.profile, 'profile'), blocked))
						return fixture.launcher.launch(options)
					},
				},
			},
			{ pid },
		)
		try {
			await expect(fixture.server.start()).rejects.toMatchObject({
				code: 'SERVER_UNAVAILABLE',
			})
			expect(fixture.launcher.browsers.every((browser) => browser.destroyed)).toBe(true)
			expect(readdirSync(join(fixture.root, '.profiles'))).toEqual([])
			expect([BROWSER_SERVER_RECORD, `${BROWSER_SERVER_RECORD}.tmp`]).toContain(blocked)
		} finally {
			child.kill()
			await waitForProcessExit(pid)
			await fixture.teardown.destroy()
		}
	})
})

describe('collectOutlineEntries', () => {
	it('retains suffixes and duplicate names, deduplicates references, and ignores nonrows', () => {
		expect(
			collectOutlineEntries(
				'2 elements match "Toggle":\r\nbutton "Toggle" [ref=e9] pressed=false\r\npage "Title" url\r (5 lines)\n1: button "Toggle" [ref=e2] pressed=true [disabled]\r\n2: button "Toggle" [ref=e9] pressed=false\r\n3: # Heading\r\n4: e0 button "Invalid"\r\n5: e3 no-quoted-name\r\n[lines 1–5 of 5; the whole page]',
			),
		).toEqual(['button "Toggle" pressed=false', 'button "Toggle" pressed=true [disabled]'])
		expect(collectOutlineEntries('page "Title" url\n(0 of 0 elements)')).toEqual([])
	})
})

describe('SERVICE_BROWSER_ARGS', () => {
	it('carries the container-safe flags as a frozen list', () => {
		expect([...SERVICE_BROWSER_ARGS]).toStrictEqual([
			'--no-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
		])
		expect(Object.isFrozen(SERVICE_BROWSER_ARGS)).toBe(true)
	})
})

describe('SERVICE_ENGINE_ENV_KEY', () => {
	it('names the environment variable the compatibility matrix sets', () => {
		expect(SERVICE_ENGINE_ENV_KEY).toBe('BROWSER_COMPATIBILITY_ENGINE')
	})
})

describe('resolveServiceEngine', () => {
	it('accepts each supported engine name', () => {
		expect(resolveServiceEngine('chromium')).toBe('chromium')
		expect(resolveServiceEngine('chrome')).toBe('chrome')
		expect(resolveServiceEngine('edge')).toBe('edge')
	})

	it('leaves discovery open for an absent, empty, or unsupported value', () => {
		expect(resolveServiceEngine(undefined)).toBeUndefined()
		expect(resolveServiceEngine('')).toBeUndefined()
		expect(resolveServiceEngine('firefox')).toBeUndefined()
		expect(resolveServiceEngine('Chrome')).toBeUndefined()
	})
})

describe('requireSystemBrowser', () => {
	it('throws a message naming the install routes when every candidate source is empty', () => {
		expect(() => requireSystemBrowser({ env: {}, paths: [], names: [], stores: [] })).toThrow(
			'The service project requires a Chromium-family browser on this host and found none.',
		)
		expect(() => requireSystemBrowser({ env: {}, paths: [], names: [], stores: [] })).toThrow(
			'PLAYWRIGHT_EXECUTABLE_PATH or CHROME_PATH',
		)
	})

	it('returns the executable an explicit candidate path supplies', () => {
		const executable = fileURLToPath(new URL('setupServices.ts', import.meta.url))

		expect(
			requireSystemBrowser({ env: {}, paths: [executable], names: [], stores: [] }),
		).toStrictEqual({ executable, engine: 'chromium' })
	})
})

describe('REGISTRY_ABSENT_REASON', () => {
	it('cites the protocol error code and the command refusal a live proof asserts before skipping', () => {
		expect(REGISTRY_ABSENT_REASON).toContain('WebMCP.enable answers CDP error -32601')
		expect(REGISTRY_ABSENT_REASON).toContain('method not found')
	})
})

describe('parseProtocolDomains', () => {
	it('returns the listed domain names in reply order', () => {
		expect(
			parseProtocolDomains({
				domains: [
					{ name: 'Page', version: '1.3' },
					{ name: 'WebMCP', version: '1.3' },
				],
			}),
		).toStrictEqual(['Page', 'WebMCP'])
		expect(parseProtocolDomains({ domains: [] })).toStrictEqual([])
	})

	it('refuses a reply with no domain list or a domain with no string name', () => {
		expect(parseProtocolDomains(undefined)).toBeUndefined()
		expect(parseProtocolDomains([])).toBeUndefined()
		expect(parseProtocolDomains({ domains: { name: 'Page' } })).toBeUndefined()
		expect(
			parseProtocolDomains({ domains: [{ name: 'Page' }, { version: '1.3' }] }),
		).toBeUndefined()
		expect(parseProtocolDomains({ domains: [{ name: 7 }] })).toBeUndefined()
		expect(parseProtocolDomains({ domains: ['Page'] })).toBeUndefined()
	})
})

describe('extractOutlineReferences', () => {
	it('reads the reference of every element row the outline renderer writes, in row order', () => {
		const nodes: readonly BrowserOutlineNode[] = [
			['7', 'textbox', 'Name', 'e3'],
			['8', 'heading', 'Delivery form', undefined],
			['9', 'button', 'Submit', 'e12'],
		].map(([id, role, name, reference]) => ({
			id: id ?? '',
			parent: undefined,
			children: [],
			backend: Number(id),
			frame: 'main',
			ignored: false,
			role,
			name,
			description: undefined,
			value: undefined,
			properties: {},
			session: 'session',
			reference,
		}))
		const outline = renderBrowserOutline('http://127.0.0.1/form', 'Delivery form', nodes, 150)

		expect(extractOutlineReferences(outline.lines.map(renderBrowserLine).join('\n'))).toStrictEqual(
			[3, 12],
		)
	})

	it('extracts nothing from heading, text, and summary rows or from an empty outline', () => {
		expect(
			extractOutlineReferences(
				'page "Form" http://127.0.0.1/form (3 lines)\n1: # e5 heading\n2: e0 zero\n3: Leave e7 at the door\n[lines 1–3 of 3; the whole page]',
			),
		).toStrictEqual([])
		expect(extractOutlineReferences('')).toStrictEqual([])
	})
})

describe('extractOutlineRows', () => {
	it('reads the reference, role, and decoded name of every element row the outline renderer writes', () => {
		const nodes: readonly BrowserOutlineNode[] = [
			['7', 'textbox', 'Name', 'e3'],
			['8', 'heading', 'Delivery form', undefined],
			['9', 'button', 'Say "hi" \\ bye', 'e12'],
			['10', 'Iframe', 'Voucher form', 'e13'],
		].map(([id, role, name, reference]) => ({
			id: id ?? '',
			parent: undefined,
			children: [],
			backend: Number(id),
			frame: 'main',
			ignored: false,
			role,
			name,
			description: undefined,
			value: undefined,
			properties: {},
			session: 'session',
			reference,
		}))
		const outline = renderBrowserOutline('http://127.0.0.1/form', 'Delivery form', nodes, 150)

		expect(extractOutlineRows(outline.lines.map(renderBrowserLine).join('\n'))).toStrictEqual([
			{ reference: 'e3', role: 'textbox', name: 'Name' },
			{ reference: 'e12', role: 'button', name: 'Say "hi" \\ bye' },
			{ reference: 'e13', role: 'Iframe', name: 'Voucher form' },
		])
	})

	it('reads the rows of a receipt and nothing from heading, text, summary, or unquoted rows', () => {
		expect(
			extractOutlineRows(
				'Clicked button "Keep" [ref=e2].\n\npage "Drafts" http://127.0.0.1/confirm (5 lines)\n1: # Drafts\n2: button "Delete" [ref=e1]\n3: e0 button "Zero"\n4: e4 option\n5: Leave e7 at the door\n[lines 1–5 of 5; the whole page]',
			),
		).toStrictEqual([{ reference: 'e1', role: 'button', name: 'Delete' }])
		expect(extractOutlineRows('')).toStrictEqual([])
	})

	it('reads a read match row that repeats an outline row once, at its first occurrence', () => {
		expect(
			extractOutlineRows(
				'1 element matches "the delete button":\nbutton "Delete" [ref=e1]\n\npage "Drafts" http://127.0.0.1/confirm (2 lines)\n1: button "Keep" [ref=e2]\n2: button "Delete" [ref=e1]\n[lines 1–2 of 2; the whole page]',
			),
		).toStrictEqual([
			{ reference: 'e1', role: 'button', name: 'Delete' },
			{ reference: 'e2', role: 'button', name: 'Keep' },
		])
	})
})

describe('collectOutlinePairs', () => {
	it('collects equal sorted lists from two outlines listing the same elements in another order under other references', () => {
		const cdp =
			'page "Gift" u (3 lines)\n1: link "Desk" [ref=e1]\n2: checkbox "Gift wrap" [ref=e2]\n3: button "Apply" [ref=e3]\n[lines 1–3 of 3; the whole page]'
		const dom =
			'page "Gift" u (4 lines)\n1: button "Apply" [ref=e9]\n2: Gift wrap\n3: checkbox "Gift wrap" [ref=e7]\n4: link "Desk" [ref=e8]\n[lines 1–4 of 4; the whole page]'

		expect(collectOutlinePairs(cdp)).toStrictEqual([
			'button "Apply"',
			'checkbox "Gift wrap"',
			'link "Desk"',
		])
		expect(collectOutlinePairs(dom)).toStrictEqual(collectOutlinePairs(cdp))
		expect(collectOutlinePairs(`${dom}\noption "Small" [ref=e10]`)).not.toStrictEqual(
			collectOutlinePairs(cdp),
		)
		expect(collectOutlinePairs('(0 of 0 elements)')).toStrictEqual([])
		expect(
			collectOutlinePairs(
				`1 element matches "gift wrap":\ncheckbox "Gift wrap" [ref=e7]\n\n${dom}`,
			),
		).toStrictEqual(collectOutlinePairs(cdp))
	})
})

describe('requireOutlineReference', () => {
	const text =
		'page "Drafts" u (3 lines)\n1: button "Delete" [ref=e1]\n2: button "Keep" [ref=e2]\n3: link "Keep" [ref=e3]\n[lines 1–3 of 3; the whole page]'

	it('returns the reference of the one row with the role and the name', () => {
		expect(requireOutlineReference(text, 'button', 'Keep')).toBe('e2')
		expect(requireOutlineReference(text, 'link', 'Keep')).toBe('e3')
		expect(
			requireOutlineReference(
				`2 elements match "keep":\nbutton "Keep" [ref=e2]\nlink "Keep" [ref=e3]\n\n${text}`,
				'button',
				'Keep',
			),
		).toBe('e2')
	})

	it('refuses an absent row and a role and name two rows share', () => {
		expect(() => requireOutlineReference(text, 'button', 'Save')).toThrow(
			'Expected one outline row button "Save" and found 0',
		)
		expect(() =>
			requireOutlineReference(`${text}\nbutton "Keep" [ref=e4]`, 'button', 'Keep'),
		).toThrow('Expected one outline row button "Keep" and found 2')
	})
})

describe('requireToolText', () => {
	it('returns the text of a successful tool result from the manager and from its JSON copy', async () => {
		const tools = createToolManager()
		tools.add(
			createTool({
				name: 'echo',
				parameters: {
					type: 'object',
					properties: { text: { type: 'string' } },
					required: ['text'],
				},
				execute: (args) => String(args['text']),
			}),
		)
		const result = await tools.execute({ id: '1', name: 'echo', arguments: { text: 'ready' } })

		expect(requireToolText(result)).toBe('ready')
		expect(requireToolText(JSON.parse(JSON.stringify(result)))).toBe('ready')
	})

	it('throws the failure a result reports and refuses a result with no string value', async () => {
		const tools = createToolManager()
		tools.add(createTool({ name: 'count', execute: () => 7 }))

		expect(() =>
			requireToolText({ id: '1', name: 'read', success: false, error: 'A dialog is open' }),
		).toThrow('The tool call failed: A dialog is open')
		await expect(
			tools.execute({ id: '2', name: 'missing', arguments: {} }).then(requireToolText),
		).rejects.toThrow('The tool call failed: ')
		await expect(
			tools.execute({ id: '3', name: 'count', arguments: {} }).then(requireToolText),
		).rejects.toThrow('The tool call returned no text')
		expect(() => requireToolText(undefined)).toThrow('The tool call returned no text')
	})
})

describe('matchesToolReceipt', () => {
	const view =
		'page "Drafts" http://127.0.0.1/confirm (2 lines)\n1: # Drafts\n2: button "Keep" [ref=e2]\n[lines 1–2 of 2; the whole page]'
	const kept = { action: 'Clicked button "Keep" [ref=e2]', view }
	const placed = {
		action: 'Clicked link "Next" [ref=e1]',
		view: 'page "Next note" http://127.0.0.1/next (1 lines)\n1: # Next note\n[lines 1–1 of 1; the whole page]',
		url: 'http://127.0.0.1/next',
	}

	it('accepts the captured view, the deadline note, and for a navigation the still-loading status', () => {
		expect(matchesToolReceipt(`Clicked button "Keep" [ref=e2].\n\n${view}`, kept)).toBe(true)
		expect(
			matchesToolReceipt(`Clicked button "Keep" [ref=e2].\n\n${BROWSER_TOOL_DEADLINE_NOTE}`, kept),
		).toBe(true)
		expect(
			matchesToolReceipt(
				`Clicked link "Next" [ref=e1]; the page is still loading http://127.0.0.1/next.\n\n${placed.view}`,
				placed,
			),
		).toBe(true)
		expect(matchesToolReceipt(`Clicked link "Next" [ref=e1].\n\n${placed.view}`, placed)).toBe(true)
		expect(
			matchesToolReceipt(`Clicked link "Next" [ref=e1].\n\n${SERVICE_CHANGED_NOTE}`, placed),
		).toBe(true)
		expect(SERVICE_CHANGED_NOTE).toBe(
			'(The page changed before the view could be read; call read.)',
		)
	})

	it('accepts after a still-loading status only the destination view, the changed note, or the deadline note', () => {
		const loading =
			'Clicked link "Next" [ref=e1]; the page is still loading http://127.0.0.1/next.\n\n'
		expect(
			[placed.view, SERVICE_CHANGED_NOTE, BROWSER_TOOL_DEADLINE_NOTE].map((suffix) =>
				matchesToolReceipt(`${loading}${suffix}`, placed),
			),
		).toEqual([true, true, true])
		expect(
			[
				'',
				'the page',
				'page "" http://127.0.0.1/next\n(0 of 0 elements)',
				view,
				'(The view could not be read: gone; call read.)',
				`${SERVICE_CHANGED_NOTE}\nextra`,
			].map((suffix) => matchesToolReceipt(`${loading}${suffix}`, placed)),
		).toEqual([false, false, false, false, false, false])
	})

	it('refuses another view, another action, a capture error, a loading status without a navigation, and another URL', () => {
		expect(matchesToolReceipt(`Clicked button "Keep" [ref=e2].\n\n${view}\nextra`, kept)).toBe(
			false,
		)
		expect(matchesToolReceipt(`Clicked button "Keep" [ref=e3].\n\n${view}`, kept)).toBe(false)
		expect(
			matchesToolReceipt(
				'Clicked button "Keep" [ref=e2].\n\n(The view could not be read: gone; call read.)',
				kept,
			),
		).toBe(false)
		expect(
			matchesToolReceipt(`Clicked button "Keep" [ref=e2].\n\n${SERVICE_CHANGED_NOTE}`, kept),
		).toBe(false)
		expect(
			matchesToolReceipt(
				`Clicked button "Keep" [ref=e2]; the page is still loading http://127.0.0.1/confirm.\n\n${view}`,
				kept,
			),
		).toBe(false)
		expect(
			matchesToolReceipt(
				'Clicked link "Next" [ref=e1]; the page is still loading http://127.0.0.1/other.\n\n',
				placed,
			),
		).toBe(false)
		expect(
			matchesToolReceipt(
				'Clicked link "Next" [ref=e1]; it requested http://127.0.0.1/next and the page did not change.\n\n',
				placed,
			),
		).toBe(false)
	})
})

describe('requireDocumentToolset', () => {
	it('resolves after the page reports its toolset ready', async () => {
		const read: string[] = []
		const page = createDocumentReadinessProbe(read)

		await expect(requireDocumentToolset(page, 1_000)).resolves.toBeUndefined()
		expect(read).toStrictEqual([
			'document.body.dataset.ready ?? document.body.dataset.failed',
			'document.body.dataset.ready ?? document.body.dataset.failed',
			'document.body.dataset.ready ?? document.body.dataset.failed',
			'document.body.dataset.failed',
		])
	})

	it('throws the error the page recorded, and names the import when the page reports nothing', async () => {
		const failed = createDocumentFailureProbe('TypeError: Failed to fetch')
		const silent = createDocumentFailureProbe(undefined)

		await expect(requireDocumentToolset(failed, 1_000)).rejects.toThrow(
			'Precondition failed: the document toolset did not start: TypeError: Failed to fetch',
		)
		await expect(requireDocumentToolset(silent, 50)).rejects.toThrow(
			'precondition: the document page imported dist/src/browser and started its toolset',
		)
	})
})

describe('SERVICE_REGISTRY_ARGS', () => {
	it('carries the feature switch that exposes the WebMCP domain as a frozen list', () => {
		expect([...SERVICE_REGISTRY_ARGS]).toStrictEqual(['--enable-features=WebMCP'])
		expect(Object.isFrozen(SERVICE_REGISTRY_ARGS)).toBe(true)
	})
})

describe('scanServiceSkips', () => {
	const reasons = ['REGISTRY_ABSENT_REASON']

	it('accepts a conditional context skip on an identifier, a member path, or a call citing a listed reason', () => {
		expect(
			scanServiceSkips(
				[
					'context.skip(!started, REGISTRY_ABSENT_REASON)',
					'context.skip( !registry.started , REGISTRY_ABSENT_REASON )',
					"context.skip(!domains.includes('WebMCP'), REGISTRY_ABSENT_REASON)",
				].join('\n'),
				reasons,
			),
		).toStrictEqual([])
		expect(scanServiceSkips("it('runs', async () => undefined)", reasons)).toStrictEqual([])
	})

	it('reports chained and declared skips on every receiver', () => {
		expect(
			scanServiceSkips(
				[
					"it.skip.each([1])('case', () => undefined)",
					"describe.skip('block', () => undefined)",
					"test.skip('case', () => undefined)",
					"it.skipIf(absent)('case', () => undefined)",
					"it.runIf(present)('case', () => undefined)",
					"it.concurrent.skip('case', () => undefined)",
				].join('\n'),
				reasons,
			),
		).toStrictEqual([
			"it.skip.each([1])('case', () => undefined)",
			"describe.skip('block', () => undefined)",
			"test.skip('case', () => undefined)",
			"it.skipIf(absent)('case', () => undefined)",
			"it.runIf(present)('case', () => undefined)",
			"concurrent.skip('case', () => undefined)",
		])
	})

	it('reports a context skip whose condition is a literal or missing, or whose reason is not listed', () => {
		expect(
			scanServiceSkips(
				[
					'context.skip(!false, REGISTRY_ABSENT_REASON)',
					'context.skip(!true, REGISTRY_ABSENT_REASON)',
					'context.skip(REGISTRY_ABSENT_REASON)',
					'context.skip(started, REGISTRY_ABSENT_REASON)',
					"context.skip(!started, 'registry absent')",
					'context.skip(!started, OTHER_REASON)',
					'context.skip(!started, REGISTRY_ABSENT_REASON, extra)',
					'context.skip()',
					'const skip = context.skip',
				].join('\n'),
				reasons,
			),
		).toStrictEqual([
			'context.skip(!false, REGISTRY_ABSENT_REASON)',
			'context.skip(!true, REGISTRY_ABSENT_REASON)',
			'context.skip(REGISTRY_ABSENT_REASON)',
			'context.skip(started, REGISTRY_ABSENT_REASON)',
			"context.skip(!started, 'registry absent')",
			'context.skip(!started, OTHER_REASON)',
			'context.skip(!started, REGISTRY_ABSENT_REASON, extra)',
			'context.skip()',
			'context.skip',
		])
	})
})

describe('requireCacheRestore', () => {
	it('accepts a recorded back-forward cache restore with no reported miss', () => {
		expect(
			requireCacheRestore(
				[
					{ frame: { id: 'main' }, type: 'Navigation' },
					{ frame: { id: 'main' }, type: 'BackForwardCacheRestore' },
				],
				[],
			),
		).toBeUndefined()
	})

	it('names every reported miss reason and the remedy, even beside a restore', () => {
		expect(() =>
			requireCacheRestore(
				[{ type: 'BackForwardCacheRestore' }],
				[
					{
						notRestoredExplanations: [
							{ type: 'Circumstantial', reason: 'CacheLimit' },
							{ type: 'Circumstantial', reason: 'TimeoutPuttingInCache' },
						],
					},
					{ loaderId: 'L1' },
				],
			),
		).toThrow(
			'Precondition failed: the host did not restore the page from the back-forward cache (CacheLimit, TimeoutPuttingInCache, unnamed); run the service project with fewer concurrent browsers.',
		)
	})

	it('refuses a navigation that was neither restored nor reported missed', () => {
		expect(() => requireCacheRestore([{ type: 'Navigation' }], [])).toThrow(
			'Precondition failed: the history navigation committed without a back-forward cache restore and without a reported cache miss.',
		)
		expect(() => requireCacheRestore([], [])).toThrow('without a back-forward cache restore')
	})
})

describe('tests/services/chromium readiness', () => {
	it('resolves its browser through requireSystemBrowser in every service proof and skips only with a reason this module cites', () => {
		const proofs = readdirSync(SERVICE_DIRECTORY).filter((name) => name.endsWith('.test.ts'))
		const reasons = Object.entries(setupServices)
			.filter(([name, value]) => name.endsWith('_REASON') && isString(value))
			.map(([name]) => name)

		expect(proofs.length).toBeGreaterThan(0)
		expect(reasons).toContain('REGISTRY_ABSENT_REASON')
		for (const proof of proofs) {
			const source = readFileSync(join(SERVICE_DIRECTORY, proof), 'utf8')
			expect(source).toContain('requireSystemBrowser(')
			expect(scanServiceSkips(source, reasons)).toStrictEqual([])
		}
	})
})

describe('setupServices worker, context, holder, and skip helpers', () => {
	it('serves service, dedicated, and shared worker fixtures plus index markup', async () => {
		const fixture = await createLoopback(createServer(handleServiceWorkerFixture))
		try {
			for (const [path, fragment] of [
				['/service-worker.js', 'skipWaiting'],
				['/dedicated-worker.js', 'dedicated:'],
				['/shared-worker.js', 'shared:'],
				['/', '<title>Service worker activation</title>'],
			] as const) {
				const response = await fetch(`${fixture.url}${path}`)
				expect(response.status).toBe(200)
				expect(await response.text()).toContain(fragment)
			}
		} finally {
			await fixture.destroy()
		}
	})

	it('masks e-references, reads context download folders, and splits skip arguments', () => {
		expect(maskBrowserReferences('Clicked button "Save" [ref=e12] and [ref=e4]')).toBe(
			'Clicked button "Save" [ref=e#] and [ref=e#]',
		)
		const scratch = createScratch()
		try {
			const downloads = scratch.ensure('contexts/alpha/downloads')
			scratch.ensure('contexts/beta')
			expect(readContextFolders(scratch.path)).toEqual([downloads])
		} finally {
			scratch.destroy()
		}
		expect([...new BrowserServiceSkip('FLAG, helper(a, b)), tail')]).toEqual([
			'FLAG',
			' helper(a, b)',
		])
	})

	it('calls holder and context tools and drives ContextFixture routes over an in-process MCP pair', async () => {
		const fixture = new ContextFixture()
		await fixture.start()
		const calls: Array<{
			readonly name: string
			readonly args: Readonly<Record<string, unknown>>
		}> = []
		const tools = createToolManager()
		tools.add(
			createTool({
				name: 'acquire',
				description: 'Acquires a holder',
				parameters: { type: 'object', properties: { purpose: { type: 'string' } } },
				execute: async (args) => {
					calls.push({ name: 'acquire', args })
					return { holder: 'holder-1' }
				},
			}),
		)
		tools.add(
			createTool({
				name: 'execute',
				description: 'Executes a holder tool',
				parameters: {
					type: 'object',
					properties: {
						holder: { type: 'string' },
						name: { type: 'string' },
						arguments: { type: 'object' },
					},
				},
				execute: async (args) => {
					calls.push({ name: 'execute', args })
					if (
						args['name'] === 'navigate' &&
						typeof args['arguments'] === 'object' &&
						args['arguments'] !== null
					) {
						const targetUrl = String(Reflect.get(args['arguments'], 'url'))
						const ticket = new URL(targetUrl).searchParams.get('ticket')
						if (ticket !== null) await fetch(`${fixture.url}/ready/${ticket}`)
						return 'navigated'
					}
					if (args['name'] === 'read') return 'page {"cookie":"ok"} end'
					return 'executed'
				},
			}),
		)
		for (const name of ['record', 'navigate', 'save', 'read'] as const) {
			tools.add(
				createTool({
					name,
					description: `Direct ${name}`,
					parameters: { type: 'object', properties: {} },
					execute: async (args) => {
						calls.push({ name, args })
						return name === 'read' ? 'page {"cookie":"direct"} end' : `direct:${name}`
					},
				}),
			)
		}
		const server = createMCPServer({
			identity: { name: 'setup-services-test', version: '1' },
			tools,
		})
		const legacy = createMCPLegacy(server)
		const emitter = new Emitter<MCPMessageTransportEventMap>()
		const client = createMCPClient({
			identity: { name: 'holder-test', version: '1' },
			transport: {
				emitter,
				session: undefined,
				duplex: true,
				start: async () => undefined,
				close: async () => undefined,
				send: async (message) => {
					for (const invocation of 'method' in message ? [message] : []) {
						const reply = await legacy.dispatch(invocation)
						for (const response of reply !== undefined && 'jsonrpc' in reply ? [reply] : [])
							emitter.emit('message', response)
					}
				},
			},
		})
		try {
			await client.connect()
			expect(await acquireHolder(client, 'test hold')).toBe('holder-1')
			expect(await callHolderServer(client, 'read', { from: 1 })).toBe(
				'page {"cookie":"direct"} end',
			)
			expect(await callContextTool(client, 'holder-1', 'read', { from: 1 })).toBe(
				'page {"cookie":"ok"} end',
			)
			await recordHolderJourney(client, 'flow-a', `${fixture.url}/`)
			await recordHolderJourney(client, 'flow-b', `${fixture.url}/`, 'holder-1')
			expect(calls.some((entry) => entry.name === 'save')).toBe(true)
			expect(calls.some((entry) => entry.name === 'execute')).toBe(true)

			const state = await fixture.read(client, 'holder-1')
			expect(state.state).toEqual({ cookie: 'ok' })
			const cached = await fetch(`${fixture.url}/cached/item`)
			expect(await cached.text()).toBe('Cached context response')
			expect(fixture.count('/cached/item')).toBe(1)
			const [b1, b2] = await Promise.all([
				fetch(`${fixture.url}/barrier/two`),
				fetch(`${fixture.url}/barrier/two`),
			])
			expect(await b1.text()).toBe('Both holders are busy')
			expect(await b2.text()).toBe('Both holders are busy')
			expect(await (await fetch(`${fixture.url}/worker.js`)).text()).toContain('skipWaiting')
			expect(await (await fetch(`${fixture.url}/download/payload`)).text()).toBe('payload')
			expect(await (await fetch(`${fixture.url}/`)).text()).toContain('<!doctype html>')
		} finally {
			await fixture.destroy()
			await client.disconnect()
		}
	})

	it('locates, inspects, and completes downloads against a holder profile backed by CDPTestServer', async () => {
		const scratch = createScratch()
		const peer = await createCDPTestServer()
		const profile = scratch.ensure('.profiles/holder-profile')
		writeFileSync(
			join(profile, 'browse.json'),
			JSON.stringify({
				pid: process.pid,
				endpoint: `ws://127.0.0.1:${peer.port}/devtools/browser/holder-1`,
			}),
		)
		const targetUrl = 'https://holder.example.test/'
		peer.script('Target.getTargets', {
			targetInfos: [{ targetId: 'target-1', browserContextId: 'ctx-1', url: targetUrl }],
		})
		peer.script('Target.attachToTarget', { sessionId: 'dl-session' })
		peer.script('Page.enable', {})
		const tools = createToolManager()
		tools.add(
			createTool({
				name: 'read',
				description: 'Reads page',
				parameters: { type: 'object', properties: {} },
				execute: async () => '1: link "Download context file" [ref=e5] /download/mark',
			}),
		)
		tools.add(
			createTool({
				name: 'click',
				description: 'Clicks link',
				parameters: { type: 'object', properties: { ref: { type: 'string' } } },
				execute: async () => {
					const downloads = scratch.ensure('.profiles/holder-profile/contexts/ctx-1/downloads')
					writeFileSync(join(downloads, 'context.txt'), 'marker-ok')
					peer.event('Page.downloadProgress', { state: 'completed' }, 'dl-session')
					return 'Downloaded'
				},
			}),
		)
		const server = createMCPServer({
			identity: { name: 'setup-services-test', version: '1' },
			tools,
		})
		const legacy = createMCPLegacy(server)
		const emitter = new Emitter<MCPMessageTransportEventMap>()
		const client = createMCPClient({
			identity: { name: 'holder-test', version: '1' },
			transport: {
				emitter,
				session: undefined,
				duplex: true,
				start: async () => undefined,
				close: async () => undefined,
				send: async (message) => {
					for (const invocation of 'method' in message ? [message] : []) {
						const reply = await legacy.dispatch(invocation)
						for (const response of reply !== undefined && 'jsonrpc' in reply ? [reply] : [])
							emitter.emit('message', response)
					}
				},
			},
		})
		try {
			await client.connect()
			const found = await findHolderProfile(scratch.path, targetUrl)
			expect(found.profile).toBe(profile)
			const observer = await inspectHolderContext(scratch.path, targetUrl)
			try {
				expect(observer.context).toBe('ctx-1')
				expect(observer.target).toBe('target-1')
				const downloaded = await downloadContextFile(
					client,
					undefined,
					profile,
					'marker-ok',
					observer.target,
				)
				expect(readFileSync(downloaded, 'utf8')).toBe('marker-ok')
			} finally {
				await observer.client.close()
			}
		} finally {
			await client.disconnect()
			await peer.close()
			scratch.destroy()
		}
	})

	it('opens the built holder server when build artifacts and a system browser exist', async (context) => {
		const built = fileURLToPath(new URL('../dist/bin/main.js', import.meta.url))
		const hasBrowser =
			readdirSync('.').includes('dist') && attempt(() => requireSystemBrowser()).success
		context.skip(
			!hasBrowser,
			`Built ${built} or system browser unavailable during isolated setup run`,
		)
		const scratch = createScratch()
		const opened = await openHolderServer(scratch.path, 1)
		try {
			expect(await callHolderServer(opened.client, 'read', { from: 1 })).toContain('about:blank')
		} finally {
			await opened.client.disconnect()
			scratch.destroy()
		}
	}, 30_000)
})
