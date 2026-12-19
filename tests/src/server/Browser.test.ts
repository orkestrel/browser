import { BrowserFixtureValue } from '../../setup.js'
/**
 * Browser façade tests.
 *
 * Exercises discovery, connection, context sync, and lifecycle against an
 * in-process CDP test server (real HTTP + WebSocket sockets, no mocks — see
 * `createCDPTestServer` in `tests/setupServer.ts`). Flows that require a real
 * Chromium binary run in the `service:chromium` project, from `tests/services/chromium/browser.test.ts`,
 * which hard-requires a discovered browser rather than skipping without one.
 */

import type { BrowserContextInterface } from '@src/core'
import type { CDPTestServerInterface } from '../../setupServer.js'
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import {
	createBrowser,
	createWebSocketCDPTransport,
	BROWSER_PROCESS_EXIT_CAUSE,
	BROWSER_TRANSPORT_LOSS_CAUSE,
	BROWSER_TRANSPORT_LOSS_DEFER_MS,
} from '@src/server'
import { CDPClient, isBrowserError } from '@src/core'
import { createRecorder, requireValue, waitForCondition, waitForDelay } from '@orkestrel/test'
import { isRunning } from '@orkestrel/test/server'
import {
	COOPERATIVE_SIGTERM,
	createCDPTestServer,
	createFakeBrowserProcess,
	createTempDirectory,
	observeBrowserPipes,
	reservePort,
	destroyFakeBrowsers,
	destroyTempDirectories,
	waitForProcessExit,
} from '../../setupServer.js'
import { ignoreCall, throwListenerError } from '../../setup.js'

// === Test scaffolding

const server = new BrowserFixtureValue<CDPTestServerInterface | undefined>(undefined)

describe('Browser eager U2', () => {
	it('reports the endpoint and pings across attachment lifecycle states', async () => {
		server.value = await createCDPTestServer()
		server.required.script('Browser.getVersion', { product: 'Fixture/1.0' })
		server.required.script('Browser.close', {})
		const browser = createBrowser({ cdp: { endpoint: server.required.endpoint } })
		try {
			expect(browser.endpoint).toBeUndefined()
			await expect(browser.ping()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
			await browser.connect()
			expect(browser.endpoint).toBe(server.required.endpoint)
			await expect(browser.ping()).resolves.toBeUndefined()
			expect(
				server.required.received.filter((request) => request.method === 'Browser.getVersion'),
			).toHaveLength(1)
			expect(browser.status).toBe('connected')
			await browser.disconnect()
			expect(browser.endpoint).toBeUndefined()
			await expect(browser.ping()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
			await browser.connect()
			browser.adopt()
			await browser.disconnect()
			expect(browser.endpoint).toBe(server.required.endpoint)
			await expect(browser.ping()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
		} finally {
			await browser.destroy()
		}
		expect(browser.endpoint).toBeUndefined()
		await expect(browser.ping()).rejects.toThrow(expect.objectContaining({ code: 'CLOSED' }))
	})

	it('uses the command deadline and honors ping cancellation', async () => {
		server.value = await createCDPTestServer()
		// The same budget covers the local upgrade and target sync before the unanswered ping;
		// allow a second for host scheduling while keeping the inherited-deadline proof bounded.
		const browser = createBrowser({ cdp: { endpoint: server.required.endpoint }, timeout: 1000 })
		try {
			await browser.connect()
			await expect(browser.ping()).rejects.toMatchObject({ code: 'TIMEOUT' })
			const controller = new AbortController()
			const pending = browser.ping({ signal: controller.signal })
			const reason = new Error('ping cancelled')
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			expect(browser.status).toBe('connected')
		} finally {
			await browser.destroy()
		}
	})
})

describe('Browser suite', () => {
	afterEach(async () => {
		await server.value?.close()
		server.value = undefined
		// Safety net — SIGKILLs any fake browser process a failed/aborted test
		// left running, in addition to each test's own explicit kills.
		await destroyFakeBrowsers()
		await destroyTempDirectories()
	})

	// A port nothing is listening on — used for "no CDP endpoint reachable" cases.
	const UNUSED_PORT = 19_991

	// === idle state

	describe('idle state', () => {
		it('starts in idle status', () => {
			const browser = createBrowser()
			expect(browser.status).toBe('idle')
			expect(browser.status).not.toBe('connected')
			expect(browser.connection).toBeUndefined()
			expect(browser.owned).toBeUndefined()
		})

		it('defaults to chromium engine', () => {
			const browser = createBrowser()
			expect(browser.engine).toBe('chromium')
		})

		it('returns undefined from context before connect', () => {
			const browser = createBrowser()
			expect(browser.context()).toBeUndefined()
			expect(browser.context(0)).toBeUndefined()
		})

		it('returns undefined from context with negative index before connect', () => {
			const browser = createBrowser()
			expect(browser.context(-1)).toBeUndefined()
		})

		it('returns empty array from contexts before connect', () => {
			const browser = createBrowser()
			expect(browser.contexts()).toHaveLength(0)
		})

		it('returns a new array from contexts each time', () => {
			const browser = createBrowser()
			const a = browser.contexts()
			const b = browser.contexts()
			expect(a).not.toBe(b)
		})

		it('forwards listener failures to the configured emitter error handler', async () => {
			const errors = createRecorder<[unknown, string]>()
			createBrowser({
				on: {
					idle: throwListenerError,
				},
				error: errors.handler,
			})

			await waitForCondition('the idle error was reported', () => errors.count === 1)
			expect(errors.calls[0]?.[1]).toBe('idle')
		})

		it('throws BrowserError on create when not connected', async () => {
			const browser = createBrowser()
			await expect(browser.create()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
		})

		it('is a no-op on disconnect when not connected', async () => {
			const browser = createBrowser()
			await browser.disconnect()
			expect(browser.status).toBe('idle')
		})

		it('returns an undefined endpoint from discover when no CDP endpoint is available', async () => {
			const browser = createBrowser({ cdp: { port: UNUSED_PORT } })
			const result = await browser.discover()
			expect(result.endpoint).toBeUndefined()
			expect(result.browser).toBeUndefined()
		})

		it('returns a well-shaped result from discover', async () => {
			const browser = createBrowser({ cdp: { port: UNUSED_PORT } })
			const result = await browser.discover()
			expect(Object.keys(result).sort()).toEqual(['browser', 'endpoint'])
		})

		it('finds a reachable in-process CDP endpoint on discover', async () => {
			server.value = await createCDPTestServer()
			const browser = createBrowser({ cdp: { port: server.required.port } })
			const result = await browser.discover()
			expect(result.endpoint).toBe(server.required.endpoint)
			expect(result.browser).toBe('Test/1.0')
		})

		it('runs discover multiple times without side effects', async () => {
			const browser = createBrowser({ cdp: { port: UNUSED_PORT } })
			const r1 = await browser.discover()
			const r2 = await browser.discover()
			expect(r1.endpoint).toBeUndefined()
			expect(r2.endpoint).toBeUndefined()
		})
	})

	// === destroyed state

	describe('destroyed state', () => {
		it('is idempotent when destroy runs from idle', async () => {
			const browser = createBrowser()
			await browser.destroy()
			await browser.destroy()
			expect(browser.status).not.toBe('connected')
		})

		it('throws BrowserError on connect after destroy', async () => {
			const browser = createBrowser()
			await browser.destroy()
			await expect(browser.connect()).rejects.toThrow(expect.objectContaining({ code: 'CLOSED' }))
		})

		it('throws BrowserError on create after destroy', async () => {
			const browser = createBrowser()
			await browser.destroy()
			await expect(browser.create()).rejects.toThrow(expect.objectContaining({ code: 'CLOSED' }))
		})

		it('is a no-op on disconnect after destroy', async () => {
			const browser = createBrowser()
			await browser.destroy()
			await browser.disconnect()
			expect(browser.status).not.toBe('connected')
		})

		it('returns undefined from context after destroy', async () => {
			const browser = createBrowser()
			await browser.destroy()
			expect(browser.context()).toBeUndefined()
		})

		it('returns empty from contexts after destroy', async () => {
			const browser = createBrowser()
			await browser.destroy()
			expect(browser.contexts()).toHaveLength(0)
		})

		it('runs discover passively after destroy', async () => {
			const browser = createBrowser({ cdp: { port: UNUSED_PORT } })
			await browser.destroy()
			const result = await browser.discover()
			expect(result.endpoint).toBeUndefined()
		})
	})

	// === abort handling

	describe('abort handling', () => {
		it('throws BrowserError on connect with pre-aborted signal', async () => {
			const controller = new AbortController()
			controller.abort()
			const browser = createBrowser({ signal: controller.signal })
			await expect(browser.connect()).rejects.toThrow(
				expect.objectContaining({ code: 'CONNECTION' }),
			)
		})

		it('leaves status as idle on connect with pre-aborted signal', async () => {
			const controller = new AbortController()
			controller.abort()
			const browser = createBrowser({ signal: controller.signal })
			try {
				await browser.connect()
			} catch {
				// expected
			}
			expect(browser.status).toBe('idle')
		})

		it('throws BrowserError on create after aborted connection', async () => {
			const controller = new AbortController()
			controller.abort()
			const browser = createBrowser({ signal: controller.signal })
			try {
				await browser.connect()
			} catch {
				// expected
			}
			await expect(browser.create()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
		})
	})

	// === connect() through CDP discovery (in-process server, no real browser)

	describe('connect() through CDP discovery', () => {
		it('connects over CDP when the endpoint reports no targets', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()

			expect(browser.status).toBe('connected')
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('cdp')
			expect(browser.owned).toBe(false)
			expect(browser.contexts()).toHaveLength(0)

			await browser.destroy()
		})

		it('is a no-op on connect when already connected', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()
			expect(browser.status).toBe('connected')
			await browser.connect()
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})

		it('detaches on disconnect without closing the underlying connection state', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()
			expect(browser.status).toBe('connected')
			await browser.disconnect()
			expect(browser.status).toBe('disconnected')
			expect(browser.status).not.toBe('connected')
			expect(browser.connection).toBeUndefined()
			expect(browser.owned).toBeUndefined()
			await expect(browser.create()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)

			await browser.destroy()
		})

		it('shares one connection attempt across concurrent callers', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await Promise.all([browser.connect(), browser.connect()])

			expect(browser.status).toBe('connected')
			expect(server.required.sockets).toBe(1)
			await browser.destroy()
		})

		it('waits on final disconnect for a reconnect queued behind disconnect', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			const first = browser.disconnect()
			const reconnecting = browser.connect()
			const final = browser.disconnect()
			await Promise.all([first, reconnecting, final])

			expect(browser.status).not.toBe('connected')
			expect(browser.owned).toBeUndefined()
			await browser.destroy()
		})

		it('waits on disconnect called during connect and then detaches', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			const connecting = browser.connect()
			const disconnecting = browser.disconnect()
			await Promise.all([connecting, disconnecting])

			expect(browser.status).not.toBe('connected')
			expect(browser.owned).toBeUndefined()
			await browser.destroy()
		})

		it('retains responsibility across disconnect on adopt and shuts down on destroy', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Browser.close', {})
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			browser.adopt()
			expect(browser.owned).toBe(true)
			await browser.disconnect()
			expect(browser.owned).toBe(true)

			await browser.connect()
			expect(browser.owned).toBe(true)
			await browser.disconnect()
			await browser.destroy()

			expect(
				server.required.received.filter((message) => message.method === 'Browser.close'),
			).toHaveLength(1)
			expect(browser.owned).toBeUndefined()
		})

		it('rejects on adopt when there is no active connection', () => {
			const browser = createBrowser()
			expect(() => browser.adopt()).toThrow(expect.objectContaining({ code: 'DISCONNECTED' }))
		})

		it('cancels an in-flight connection on destroy without waiting for its full timeout', async () => {
			server.value = await createCDPTestServer()
			server.required.hang(true)
			const browser = createBrowser({ cdp: { port: server.required.port }, timeout: 5000 })
			const connecting = browser.connect().catch((error: unknown) => error)
			const start = performance.now()

			await browser.destroy()
			const error = await connecting

			expect(error).toMatchObject({ name: 'BrowserError', code: 'CLOSED' })
			expect(performance.now() - start).toBeLessThan(1000)
			expect(browser.status).not.toBe('connected')
		})

		it('reconnects after disconnect', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()
			await browser.disconnect()
			expect(browser.status).not.toBe('connected')

			await browser.connect()
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})

		it('awaits the underlying socket close on disconnect before resolving', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()
			expect(server.required.sockets).toBe(1)

			await browser.disconnect()

			await waitForCondition(
				'the test server has no open sockets',
				() => server.value?.sockets === 0,
				{ budget: 500 },
			)
			expect(server.required.sockets).toBe(0)

			await browser.connect()
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})
	})

	// === syncContexts — existing targets attached on connect

	describe('syncContexts()', () => {
		it('syncs an existing page target into a context on connect', async () => {
			server.value = await createCDPTestServer()
			server.required.list([
				{ id: 'target-1', type: 'page', title: 'Existing', url: 'about:blank' },
			])
			server.required.script('Target.attachToTarget', { sessionId: 'session-1' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Target.detachFromTarget', {})

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			expect(browser.contexts()).toHaveLength(1)
			expect(browser.context()).toBeDefined()
			expect(browser.context()?.pages()).toHaveLength(1)

			await browser.destroy()
		})

		it('syncs targets through an explicit endpoint without relying on separate host/port options', async () => {
			server.value = await createCDPTestServer()
			server.required.list([
				{
					id: 'endpoint-target',
					type: 'page',
					title: 'Endpoint',
					url: 'https://example.com/endpoint',
				},
			])
			server.required.script('Target.attachToTarget', { sessionId: 'endpoint-session' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Target.detachFromTarget', {})

			const browser = createBrowser({ cdp: { endpoint: server.required.endpoint } })
			await browser.connect()

			expect(browser.context()?.page()?.url).toBe('https://example.com/endpoint')

			await browser.destroy()
		})

		it('ignores non-page targets when syncing', async () => {
			server.value = await createCDPTestServer()
			server.required.list([{ id: 'worker-1', type: 'worker', title: '', url: '' }])

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			expect(browser.contexts()).toHaveLength(0)

			await browser.destroy()
		})
	})

	// === create() — page creation through the CDP test server

	describe('create()', () => {
		it('creates a page and emits the page event', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Target.createTarget', { targetId: 'new-target' })
			server.required.script('Target.attachToTarget', { sessionId: 'session-2' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Target.detachFromTarget', {})
			server.required.script('Target.closeTarget', {})

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			const emitted = new BrowserFixtureValue<unknown>(undefined)
			browser.emitter.on('page', (page) => {
				emitted.value = page
			})

			const page = await browser.create()

			expect(page).toBeDefined()
			expect(emitted.value).toBe(page)
			expect(browser.contexts()).toHaveLength(1)

			await browser.destroy()
		})

		it('sends viewport metrics when a viewport option is provided', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Target.createTarget', { targetId: 'new-target' })
			server.required.script('Target.attachToTarget', { sessionId: 'session-3' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Emulation.setDeviceMetricsOverride', {})
			server.required.script('Target.detachFromTarget', {})
			server.required.script('Target.closeTarget', {})

			const browser = createBrowser({
				cdp: { port: server.required.port },
				viewport: { width: 800, height: 600 },
			})
			await browser.connect()
			await browser.create()

			const metrics = server.required.received.find(
				(m) => m.method === 'Emulation.setDeviceMetricsOverride',
			)
			expect(metrics?.params?.['width']).toBe(800)
			expect(metrics?.params?.['height']).toBe(600)

			await browser.destroy()
		})
	})

	describe('isolate()', () => {
		// C1
		it('disposes a late context before browser teardown settles', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Target.disposeBrowserContext', {})
			const browser = createBrowser({ cdp: { endpoint: server.required.endpoint } })
			await browser.connect()
			const events = createRecorder<[BrowserContextInterface]>()
			browser.emitter.on('context', events.handler)
			const creating = browser.isolate().catch((error: unknown) => error)
			try {
				await waitForCondition(
					'context creation reached CDP',
					() =>
						server.value?.received.some(
							(message) => message.method === 'Target.createBrowserContext',
						) === true,
				)
				const request = server.required.received.find(
					(message) => message.method === 'Target.createBrowserContext',
				)
				if (request === undefined) throw new Error('Missing creation')
				const ending = browser.destroy()
				server.required.reply(request.id, { browserContextId: 'late-context' })
				expect(await creating).toMatchObject({ name: 'BrowserError', code: 'CLOSED' })
				await ending
				expect(events.count).toBe(0)
				expect(browser.contexts()).toEqual([])
				expect(
					server.required.received
						.filter((message) => message.method === 'Target.disposeBrowserContext')
						.map((message) => message.params?.['browserContextId']),
				).toEqual(['late-context'])
			} finally {
				await browser.destroy()
			}
		})
		it('creates and emits a configured incognito CDP context', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Target.createBrowserContext', { browserContextId: 'context-1' })
			server.required.script('Browser.setDownloadBehavior', {})
			server.required.script('Target.disposeBrowserContext', {})
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()
			const contexts = createRecorder<[context: BrowserContextInterface]>()
			browser.emitter.on('context', contexts.handler)

			const context = await browser.isolate({
				proxy: { server: 'http://proxy.test:8080', bypass: ['localhost', '*.internal'] },
				origins: ['https://trusted.test'],
				downloads: { path: 'C:\\downloads', named: true },
				emulation: { locale: 'en-GB', viewport: { width: 900, height: 700 } },
			})

			expect(context.id).toBe('context-1')
			expect(browser.contexts()).toContain(context)
			expect(contexts.calls).toEqual([[context]])
			expect(
				server.required.received.find((message) => message.method === 'Target.createBrowserContext')
					?.params,
			).toEqual({
				disposeOnDetach: false,
				proxyServer: 'http://proxy.test:8080',
				proxyBypassList: 'localhost,*.internal',
				originsWithUniversalNetworkAccess: ['https://trusted.test'],
			})
			expect(
				server.required.received.find((message) => message.method === 'Browser.setDownloadBehavior')
					?.params,
			).toEqual({
				behavior: 'allowAndName',
				browserContextId: 'context-1',
				downloadPath: 'C:\\downloads',
				eventsEnabled: true,
			})

			await context.close()
			expect(browser.contexts()).not.toContain(context)
			await browser.destroy()
		})

		it('rejects isolation while disconnected', async () => {
			const browser = createBrowser()

			await expect(browser.isolate()).rejects.toThrow(
				expect.objectContaining({ code: 'DISCONNECTED' }),
			)
		})

		it('rejects malformed context configuration before creating remote state', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			await expect(browser.isolate({ proxy: { server: '' } })).rejects.toThrow(
				'proxy server cannot be empty',
			)
			await expect(browser.isolate({ origins: ['ftp://example.com'] })).rejects.toThrow(
				'absolute HTTP(S) origin',
			)
			const suppliedId = { id: 'existing-context', viewport: { width: 640, height: 480 } }
			await expect(browser.isolate(suppliedId)).rejects.toThrow(
				expect.objectContaining({ code: 'ARGUMENT' }),
			)
			await expect(browser.isolate({ viewport: { width: 0, height: 480 } })).rejects.toThrow(
				expect.objectContaining({ code: 'ARGUMENT' }),
			)

			expect(
				server.required.received.some(
					(message) => message.method === 'Target.createBrowserContext',
				),
			).toBe(false)
			await browser.destroy()
		})
	})

	// === launch path — executable resolution failure (no real browser spawned)

	describe('launch path', () => {
		it('throws BrowserError on connect when the executable does not exist', async () => {
			const browser = createBrowser({
				cdp: { port: UNUSED_PORT },
				executable: '/nonexistent/path/to/chrome-does-not-exist',
			})
			await expect(browser.connect()).rejects.toThrow(
				expect.objectContaining({ code: 'CONNECTION' }),
			)
			expect(browser.status).toBe('error')
		})

		it('disconnects and reconnects an ephemeral launch while retaining process ownership', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('launch')

			const pid = await fake.pid()

			await browser.disconnect()
			expect(browser.status).not.toBe('connected')
			expect(browser.owned).toBe(true)
			expect(browser.pid).toBe(pid)
			expect(isRunning(pid)).toBe(true)

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('launch')
			expect(browser.owned).toBe(true)

			await browser.destroy()
			expect(browser.status).not.toBe('connected')

			expect(() => process.kill(pid, 0)).toThrow('ESRCH')
		})

		it('launches with an isolated user-data directory and removes it after teardown', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const profileArgument = (await fake.arguments()).find((argument) =>
				argument.startsWith('--user-data-dir='),
			)
			if (profileArgument === undefined) throw new Error('Missing browser profile argument')
			const path = profileArgument.slice('--user-data-dir='.length)
			expect(path).toContain('orkestrel-browser-')
			expect(existsSync(path)).toBe(true)
			expect(browser.connection).toBe('launch')

			await browser.destroy()
			expect(existsSync(path)).toBe(false)
		})

		it('never removes a caller-owned persistent user-data directory', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const profile = createTempDirectory('orkestrel-browser-profile-').path
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				profile,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(await fake.arguments()).toContain(`--user-data-dir=${profile}`)
			await browser.destroy()

			expect(existsSync(profile)).toBe(true)
		})

		it('rejects with the engine in context on connect with a requested engine and no matching installed browser', async () => {
			const browser = createBrowser({
				cdp: { port: UNUSED_PORT },
				// Forces empty discovery deterministically — on a machine with a real
				// Edge install, unconstrained discovery would find it and launch it
				// instead of rejecting.
				browsers: { engine: 'edge', env: {}, paths: [], names: [], stores: [] },
				timeout: 2000,
			})

			await expect(browser.connect()).rejects.toThrow(
				expect.objectContaining({ code: 'CONNECTION' }),
			)
			await expect(browser.connect()).rejects.toMatchObject({ context: { engine: 'edge' } })
		})

		it('releases the process on disconnect of a persistent (profile-backed) launch without killing it, allowing reattachment', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const profileDir = createTempDirectory('orkestrel-browser-profile-').path
			const port = await reservePort()

			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				profile: profileDir,
				cdp: { port },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('persistent')
			expect(browser.owned).toBe(true)

			const pid = await fake.pid()

			await expect(browser.disconnect()).resolves.toBeUndefined()
			expect(browser.status).not.toBe('connected')
			expect(browser.owned).toBe(true)

			// The process must survive disconnect() — a persistent launch is
			// released, not killed.
			expect(() => process.kill(pid, 0)).not.toThrow()

			// Reattach through CDP discovery on the same port.
			const reattached = createBrowser({ cdp: { port }, timeout: 5000 })
			await reattached.connect()
			expect(reattached.status).toBe('connected')
			expect(reattached.status).toBe('connected')
			expect(reattached.connection).toBe('cdp')

			// Destroying the reattached (CDP-discovered) session must not kill the
			// underlying process — only the original launch owns it.
			await reattached.destroy()
			expect(reattached.status).not.toBe('connected')
			expect(() => process.kill(pid, 0)).not.toThrow()

			await browser.destroy()
			await waitForProcessExit(pid)
			expect(() => process.kill(pid, 0)).toThrow('ESRCH')
		})
	})

	describe('launcher hand-off', () => {
		it('takes over the process serving CDP when the spawned launcher exits 0 before readiness', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true, launcher: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 10_000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('launch')

			const launcher = await fake.pid()
			const serving = await fake.browser()
			expect(serving).not.toBe(launcher)

			// The spawned process is gone, so a session that owned it would own
			// nothing; the session must own the process answering CDP instead.
			await waitForProcessExit(launcher)
			expect(isRunning(launcher)).toBe(false)
			expect(browser.pid).toBe(serving)
			expect(browser.owned).toBe(true)

			await browser.destroy()
			await waitForProcessExit(serving)
			expect(isRunning(serving)).toBe(false)
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('rejects when the spawned process exits with a nonzero code', async () => {
			// A real spawned executable that exits 3 straight away. The script is a
			// file rather than `node -e`, so the CDP flags that follow it stay
			// script arguments instead of being parsed as Node options.
			const script = createTempDirectory('orkestrel-browser-exit-').write(
				'exit.js',
				'process.exit(3)\n',
			)
			const browser = createBrowser({
				executable: process.execPath,
				args: [script],
				cdp: { port: await reservePort() },
				timeout: 10_000,
			})

			await expect(browser.connect()).rejects.toThrow(
				'Browser process exited before CDP became ready (code: 3)',
			)
			expect(browser.status).toBe('error')
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('rejects when a clean exit leaves no process serving CDP within the readiness budget', async () => {
			const script = createTempDirectory('orkestrel-browser-exit-').write(
				'exit.js',
				'process.exit(0)\n',
			)
			const browser = createBrowser({
				executable: process.execPath,
				args: [script],
				cdp: { port: await reservePort() },
				timeout: 1500,
			})

			await expect(browser.connect()).rejects.toThrow(
				expect.objectContaining({ code: 'CONNECTION' }),
			)
			expect(browser.status).toBe('error')
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('rejects and closes the endpoint when it does not name the process serving it', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true, launcher: true, unnamed: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 3000,
			})

			await expect(browser.connect()).rejects.toThrow(
				'The browser launcher exited without naming the process serving its CDP endpoint',
			)
			expect(browser.status).toBe('error')
			expect(browser.pid).toBeUndefined()

			// A browser the session cannot own is closed rather than left running.
			const serving = await fake.browser()
			await waitForProcessExit(serving)
			expect(isRunning(serving)).toBe(false)
		}, 20_000)
	})

	describe('launch readiness from standard error', () => {
		it('resolves without any GET /json/version during the launch', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(await fake.requests()).not.toContain('/json/version')
			await browser.destroy()
		})

		it('passes an explicit port through and reads the endpoint carrying it', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const port = await reservePort()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port },
				timeout: 5000,
			})

			await browser.connect()
			expect(await fake.arguments()).toContain(`--remote-debugging-port=${port}`)
			expect(await fake.endpoint()).toContain(`:${port}/`)
			await browser.destroy()
		})

		it('passes port 0 when no port is given and connects to the port the line names', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({ executable: fake.executable, args: fake.args, timeout: 5000 })

			await browser.connect()
			expect(await fake.arguments()).toContain('--remote-debugging-port=0')
			expect(await fake.endpoint()).not.toContain(':0/')
			await browser.destroy()
		})

		it('resolves a line split across two chunks', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true, split: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			await browser.destroy()
		})

		it('resolves a line ending with a carriage return and a line feed', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true, crlf: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			await browser.destroy()
		})

		it('rejects with the reason when the launch aborts before the line', async () => {
			const fake = createFakeBrowserProcess()
			const controller = new AbortController()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 10_000,
				signal: controller.signal,
			})

			const pending = browser.connect()
			await fake.pid()
			controller.abort()
			await expect(pending).rejects.toThrow('Connection aborted')
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('rejects within the timeout when the process never prints the line', async () => {
			const fake = createFakeBrowserProcess()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 500,
			})

			await expect(browser.connect()).rejects.toThrow('did not report a CDP endpoint within 500ms')
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('rejects with the readiness failure when the re-executed process closes the pipe without the line', async () => {
			const fake = createFakeBrowserProcess({ launcher: true, mute: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 10_000,
			})

			const start = performance.now()
			await expect(browser.connect()).rejects.toThrow(/before reporting a CDP endpoint/)
			expect(performance.now() - start).toBeLessThan(9000)
			expect(browser.pid).toBeUndefined()
		}, 20_000)

		it('answers Browser.getVersion after 1 MB of standard error output', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true, flood: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const transport = createWebSocketCDPTransport({ url: await fake.endpoint(), timeout: 5000 })
			const client = new CDPClient({ transport, timeout: 5000 })
			await client.connect()
			try {
				await waitForDelay(400)
				await expect(client.send('Browser.getVersion')).resolves.toStrictEqual({
					product: 'Fake/1.0',
				})
			} finally {
				await client.close()
				await browser.destroy()
			}
		})
	})

	describe('pid', () => {
		it('is undefined before connecting', () => {
			const browser = createBrowser()
			expect(browser.pid).toBeUndefined()
		})

		it('remains readable while a persistent owner is disconnected, then clears on destroy()', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const profileDir = createTempDirectory('orkestrel-browser-profile-').path
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				profile: profileDir,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)

			await browser.disconnect()
			expect(browser.status).not.toBe('connected')
			expect(browser.pid).toBe(pid)

			await expect(browser.destroy()).resolves.toBeUndefined()
			expect(browser.pid).toBeUndefined()
			expect(browser.status).not.toBe('connected')
		})

		it('is undefined for a CDP-attached connection', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })

			await browser.connect()
			expect(browser.pid).toBeUndefined()

			await browser.destroy()
		})

		it('returns the launched process pid', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)

			await expect(browser.destroy()).resolves.toBeUndefined()
			expect(browser.pid).toBeUndefined()
			expect(browser.status).not.toBe('connected')
		})

		it('is undefined after destroy()', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			await expect(browser.destroy()).resolves.toBeUndefined()
			expect(browser.pid).toBeUndefined()
			expect(browser.status).not.toBe('connected')
		})
	})

	// === destroy ordering

	describe('destroy() ordering', () => {
		it('emits destroy once and destroys the emitter last', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			const destroyCount = new BrowserFixtureValue(0)
			browser.emitter.on('destroy', () => {
				destroyCount.value++
			})

			await browser.destroy()

			expect(destroyCount.value).toBe(1)
			expect(browser.emitter.destroyed).toBe(true)
			expect(browser.status).not.toBe('connected')
		})

		it('is undefined after destroy', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()
			await browser.disconnect()
			await browser.destroy()
			await browser.destroy()
			expect(browser.status).not.toBe('connected')
		})
	})

	// === createBrowser factory

	describe('createBrowser', () => {
		it('returns a BrowserInterface', () => {
			const browser = createBrowser()
			expect(browser.engine).toBe('chromium')
			expect(browser.status).toBe('idle')
			expect(typeof browser.connect).toBe('function')
			expect(typeof browser.disconnect).toBe('function')
			expect(typeof browser.discover).toBe('function')
			expect(typeof browser.create).toBe('function')
			expect(typeof browser.destroy).toBe('function')
			expect(typeof browser.context).toBe('function')
			expect(typeof browser.contexts).toBe('function')
		})

		it('accepts all options', () => {
			const browser = createBrowser({
				headless: false,
				executable: '/usr/bin/chromium',
				profile: '/tmp/profile',
				cdp: { port: 9333, endpoint: 'ws://localhost:9333' },
				timeout: 60_000,
				viewport: { width: 1920, height: 1080 },
				signal: new AbortController().signal,
				args: ['--no-sandbox'],
			})
			expect(browser.engine).toBe('chromium')
		})

		it('accepts no options (defaults)', () => {
			const browser = createBrowser()
			expect(browser.engine).toBe('chromium')
		})

		it('returns a new instance on each call', () => {
			const a = createBrowser()
			const b = createBrowser()
			expect(a).not.toBe(b)
		})

		it('accepts empty options object', () => {
			const browser = createBrowser({})
			expect(browser.engine).toBe('chromium')
			expect(browser.status).toBe('idle')
		})

		it('starts with connected=false on fresh instance', () => {
			const browser = createBrowser()
			expect(browser.status).not.toBe('connected')
		})

		it('starts with connection=undefined on fresh instance', () => {
			const browser = createBrowser()
			expect(browser.connection).toBeUndefined()
		})
	})

	// === Events

	describe('events', () => {
		it('inherits emitter interface methods', () => {
			const browser = createBrowser()
			expect(browser.emitter.destroyed).toBe(false)
			expect(typeof browser.emitter.on).toBe('function')
			expect(typeof browser.emitter.once).toBe('function')
			expect(typeof browser.emitter.off).toBe('function')
			expect(typeof browser.emitter.emit).toBe('function')
			expect(typeof browser.emitter.count).toBe('function')
			expect(typeof browser.emitter.clear).toBe('function')
		})

		it('wires construction-time hooks through the on option', () => {
			const browser = createBrowser({ on: { discover: ignoreCall } })
			expect(browser.emitter.count('discover')).toBe(1)
		})

		it('emits idle event after construction', async () => {
			const idle = createRecorder<[]>()
			createBrowser({ on: { idle: idle.handler } })
			await new Promise((resolve) => queueMicrotask(() => resolve(undefined)))
			expect(idle.count).toBe(1)
		})

		it('emits idle event on disconnect', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const idle = createRecorder<[]>()
			const browser = createBrowser({
				cdp: { port: server.required.port },
				on: { idle: idle.handler },
			})
			await new Promise((resolve) => queueMicrotask(() => resolve(undefined)))
			const initialCount = idle.count

			await browser.connect()
			await browser.disconnect()

			expect(idle.count).toBeGreaterThan(initialCount)
			await browser.destroy()
		})

		it('emits discover event', async () => {
			const discovered = createRecorder<[]>()
			const browser = createBrowser({
				cdp: { port: UNUSED_PORT },
				on: { discover: discovered.handler },
			})
			await browser.discover()
			expect(discovered.count).toBe(1)
		})

		it('emits destroy event on destroy()', async () => {
			const destroyed = createRecorder<[]>()
			const browser = createBrowser({ on: { destroy: destroyed.handler } })
			await browser.destroy()
			expect(destroyed.count).toBe(1)
		})

		it('supports runtime on/off subscription', () => {
			const browser = createBrowser()
			const handler = ignoreCall
			browser.emitter.on('disconnect', handler)
			expect(browser.emitter.count('disconnect')).toBe(1)
			browser.emitter.off('disconnect', handler)
			expect(browser.emitter.count('disconnect')).toBe(0)
		})

		it('fires once and removes listener after one event', () => {
			const browser = createBrowser()
			browser.emitter.once('disconnect', () => {})
			expect(browser.emitter.count('disconnect')).toBe(1)
		})
	})

	// === external-disconnect detection (design-1)

	describe('external-disconnect detection', () => {
		it('reads connected without side effects while healthy', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const disconnect = createRecorder<[]>()
			const browser = createBrowser({
				cdp: { port: server.required.port },
				on: { disconnect: disconnect.handler },
			})
			await browser.connect()

			for (const current of Array.from({ length: 20 }, () => browser)) {
				expect(current.status).toBe('connected')
			}
			expect(disconnect.count).toBe(0)
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})

		it('triggers exactly one disconnect on transport close without reading the status first', async () => {
			const testServer = await createCDPTestServer()
			server.value = testServer
			testServer.list([])
			const disconnect = createRecorder<[]>()
			const browser = createBrowser({
				cdp: { port: testServer.port },
				on: { disconnect: disconnect.handler },
			})
			await browser.connect()

			await testServer.close()
			server.value = undefined
			await waitForCondition(
				'the browser reported one disconnect after the server closed',
				() => disconnect.count === 1,
			)

			expect(disconnect.count).toBe(1)
			expect(browser.status).toBe('disconnected')
			// An external transport loss must never send a remote Browser.close —
			// close() shuts down the shared remote ONLY on an explicit user call.
			expect(testServer.received.some((m) => m.method === 'Browser.close')).toBe(false)

			await browser.destroy()
		})

		it('never emits a spurious error or disconnect when destroy runs during the transport-loss defer window', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const errors = createRecorder<[]>()
			const disconnect = createRecorder<[]>()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
				on: {
					error: errors.handler,
					disconnect: disconnect.handler,
				},
			})

			await browser.connect()

			// Drop the transport (process stays alive) then IMMEDIATELY destroy —
			// destroy() sets #destroyed synchronously, so the deferred transport-loss
			// handler (or an in-flight immediate one) must become a no-op instead of
			// emitting its own error/disconnect on top of destroy()'s teardown.
			await fake.dropSocket()
			await browser.destroy()

			// Wait past the transport-loss defer window so any stray deferred
			// handler gets a chance to fire (and would be caught here if it did).
			await waitForDelay(BROWSER_TRANSPORT_LOSS_DEFER_MS + 100)

			expect(errors.count).toBe(0)
			expect(disconnect.count).toBe(0)
			expect(browser.status).not.toBe('connected')
		})

		it('clears a pending transport-loss defer timer on disconnect so a replacement connection stays connected', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const errors = createRecorder<[unknown]>()
			const disconnect = createRecorder<[]>()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
				on: {
					error: errors.handler,
					disconnect: disconnect.handler,
				},
			})

			try {
				await browser.connect()
				await fake.dropSocket()
				await browser.disconnect()
				await browser.connect()
				const disconnectsAfterReconnect = disconnect.count

				await waitForDelay(BROWSER_TRANSPORT_LOSS_DEFER_MS + 100)

				expect(browser.status).toBe('connected')
				expect(errors.count).toBe(0)
				expect(disconnect.count).toBe(disconnectsAfterReconnect)
			} finally {
				await browser.destroy()
			}
		})

		it('cleans up and permits reconnecting on the same instance when the process is already dead by the time a transport-loss defer resolves', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const pid = await fake.pid()

			// Drop the transport, then kill the process outright — regardless of
			// whether Node's own 'exit' event races ahead of the transport-loss
			// defer, the end state must be a fully cleared #process (no stranded
			// dead process) so the SAME instance can relaunch.
			await fake.dropSocket()
			process.kill(pid, 'SIGKILL')

			await waitForCondition('the browser released its process id', () => browser.pid === undefined)

			expect(browser.status).toBe('disconnected')
			expect(browser.pid).toBeUndefined()

			// A stranded dead #process must not block a fresh #launch with the
			// "already active" error.
			await expect(browser.connect()).resolves.toBeUndefined()
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})

		it('preserves the owned process across transport loss when it stays alive, and reattaches on the same instance', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const disconnect = createRecorder<[]>()
			const errors = createRecorder<[error: unknown]>()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
				on: {
					disconnect: disconnect.handler,
					error: errors.handler,
				},
			})

			await browser.connect()
			expect(browser.connection).toBe('launch')
			const pid = await fake.pid()

			await fake.dropSocket()
			await waitForCondition(
				'the browser reported one disconnect after the socket dropped',
				() => disconnect.count === 1,
			)

			expect(disconnect.count).toBe(1)
			expect(browser.status).toBe('disconnected')
			const lastError = errors.calls[0]?.[0]
			expect(lastError).toMatchObject({ name: 'BrowserError', code: 'CONNECTION' })
			if (!(isBrowserError(lastError) && lastError.code === 'CONNECTION')) {
				throw new Error('Expected a BrowserError')
			}
			expect(lastError.context?.['cause']).toBe(BROWSER_TRANSPORT_LOSS_CAUSE)
			expect(() => process.kill(pid, 0)).not.toThrow()

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('launch')

			await browser.destroy()
			expect(() => process.kill(pid, 0)).toThrow('ESRCH')
		})

		it('drains descendants on an observed process exit, emitting coded error then disconnect', async () => {
			const fake = createFakeBrowserProcess({
				serveCDP: true,
				descendant: process.platform !== 'win32',
			})
			const disconnect = createRecorder<[]>()
			const errors = createRecorder<[error: unknown]>()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
				on: {
					disconnect: disconnect.handler,
					error: errors.handler,
				},
			})

			await browser.connect()
			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)
			const descendant = process.platform === 'win32' ? undefined : await fake.descendant()

			process.kill(pid, 'SIGKILL')
			await waitForCondition(
				'the browser reported one disconnect after the process was killed',
				() => disconnect.count === 1,
			)

			expect(disconnect.count).toBe(1)
			expect(browser.status).toBe('disconnected')
			const lastError = errors.calls[0]?.[0]
			expect(lastError).toMatchObject({ name: 'BrowserError', code: 'CONNECTION' })
			if (!(isBrowserError(lastError) && lastError.code === 'CONNECTION')) {
				throw new Error('Expected a BrowserError')
			}
			expect(lastError.context?.['cause']).toBe(BROWSER_PROCESS_EXIT_CAUSE)
			expect(browser.pid).toBeUndefined()

			await expect(browser.destroy()).resolves.toBeUndefined()
			expect(browser.pid).toBeUndefined()
			expect(descendant === undefined || !isRunning(descendant)).toBe(true)
		})
	})

	// === destroy()/close() lifecycle matrix (design-2, design-3)

	describe('destroy()/close() matrix', () => {
		it('destroys on a CDP-attached browser without sending Target.closeTarget, leaving the server usable', async () => {
			server.value = await createCDPTestServer()
			server.required.list([
				{ id: 'target-1', type: 'page', title: 'Existing', url: 'about:blank' },
			])
			server.required.script('Target.attachToTarget', { sessionId: 'session-1' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Target.detachFromTarget', {})

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()
			expect(browser.contexts()).toHaveLength(1)

			await browser.destroy()

			const closeTargetCalls = server.required.received.filter(
				(m) => m.method === 'Target.closeTarget',
			)
			expect(closeTargetCalls).toHaveLength(0)
			// destroy() must NEVER send a remote Browser.close — it is a local
			// detach/teardown only; Browser.close is sent EXCLUSIVELY by close().
			expect(server.required.received.some((m) => m.method === 'Browser.close')).toBe(false)

			// The server (standing in for "another client's shared browser") stays usable.
			const other = createBrowser({ cdp: { port: server.required.port } })
			await other.connect()
			expect(other.status).toBe('connected')
			await other.destroy()
		})

		it('disconnects on an attached session without sending Browser.close', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()
			await browser.disconnect()

			expect(server.required.received.some((m) => m.method === 'Browser.close')).toBe(false)
			expect(browser.status).not.toBe('connected')
		})

		it('sends Browser.close on close of an attached session and cleans up locally', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			server.required.script('Browser.close', {})

			const browser = createBrowser({ cdp: { port: server.required.port } })
			await browser.connect()

			await browser.close()

			const closeCalls = server.required.received.filter((m) => m.method === 'Browser.close')
			expect(closeCalls).toHaveLength(1)
			expect(browser.status).not.toBe('connected')
			await expect(browser.connect()).rejects.toThrow(expect.objectContaining({ code: 'CLOSED' }))
		})

		it('exits the process on close of an owned session', async () => {
			const fake = createFakeBrowserProcess({
				serveCDP: true,
				descendant: process.platform !== 'win32',
			})
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			const pid = await fake.pid()
			const descendant = process.platform === 'win32' ? undefined : await fake.descendant()
			expect(browser.pid).toBe(pid)

			await expect(browser.close()).resolves.toBeUndefined()

			expect(browser.pid).toBeUndefined()
			expect(descendant === undefined || !isRunning(descendant)).toBe(true)
			expect(browser.status).not.toBe('connected')
		}, 10_000)
	})

	// === constructor engine seeding (design-5)

	describe('constructor engine seeding', () => {
		it('seeds engine from browsers.engine when provided', () => {
			const browser = createBrowser({ browsers: { engine: 'edge' } })
			expect(browser.engine).toBe('edge')
		})

		it('prefers an explicit executable over browsers.engine', () => {
			const browser = createBrowser({
				browsers: { engine: 'edge' },
				executable: '/usr/bin/google-chrome',
			})
			expect(browser.engine).toBe('chrome')
		})

		it('derives the engine from the explicit executable', () => {
			const browser = createBrowser({ executable: '/usr/bin/google-chrome' })
			expect(browser.engine).toBe('chrome')
		})

		it('defaults to chromium when neither browsers.engine nor executable is given', () => {
			const browser = createBrowser()
			expect(browser.engine).toBe('chromium')
		})
	})

	// === discover: false (design-6)

	describe('cdp.discover option', () => {
		it('rejects with a coded error naming the occupied port and does not attach', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])

			const browser = createBrowser({
				cdp: { port: server.required.port, discover: false },
				timeout: 2000,
			})

			await expect(browser.connect()).rejects.toThrow(
				expect.objectContaining({ code: 'CONNECTION' }),
			)
			await expect(
				createBrowser({
					cdp: { port: server.required.port, discover: false },
					timeout: 2000,
				}).connect(),
			).rejects.toMatchObject({ context: { port: server.required.port } })
			expect(browser.status).not.toBe('connected')
			expect(browser.connection).toBeUndefined()
		})

		it('launches directly when the port is free', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort(), discover: false },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')
			expect(browser.connection).toBe('launch')

			await browser.destroy()
		})
	})

	// === abort mid-connect leaves no orphaned process

	describe('abort mid-connect', () => {
		it('rejects promptly and leaves no live process', async () => {
			const fake = createFakeBrowserProcess({ descendant: process.platform !== 'win32' })
			const controller = new AbortController()
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: 19_998 },
				timeout: 5000,
				signal: controller.signal,
			})

			const connectPromise = browser.connect()
			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)
			const descendant = process.platform === 'win32' ? undefined : await fake.descendant()
			controller.abort()

			await expect(connectPromise).rejects.toThrow(expect.objectContaining({ code: 'CONNECTION' }))

			expect(browser.pid).toBeUndefined()
			expect(descendant === undefined || !isRunning(descendant)).toBe(true)
		})
	})

	// === post-spawn connect failure (lifecycle-1) kills the spawned process

	describe('post-spawn connect failure', () => {
		it('kills the spawned process when CDP never becomes ready', async () => {
			const fake = createFakeBrowserProcess({ descendant: process.platform !== 'win32' })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: 19_999 },
				timeout: 2000,
			})

			const connectPromise = browser.connect()
			const failure = connectPromise.catch((error: unknown) => error)
			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)
			const descendant = process.platform === 'win32' ? undefined : await fake.descendant()

			expect(await failure).toMatchObject({ name: 'BrowserError', code: 'CONNECTION' })

			expect(browser.pid).toBeUndefined()
			expect(descendant === undefined || !isRunning(descendant)).toBe(true)
		})
	})

	// === destroy() kill escalation (lifecycle-6)

	describe('destroy() kill escalation', () => {
		it.each(['destroy', 'close'] satisfies ReadonlyArray<'destroy' | 'close'>)(
			'releases the browser stderr pipe on %s even when a descendant retains its writer',
			async (method) => {
				const pipes = new Set<number>()
				const fake = createFakeBrowserProcess({ serveCDP: true, retainStderr: true })
				const browser = createBrowser({
					executable: fake.executable,
					args: fake.args,
					cdp: { port: await reservePort() },
					timeout: 5000,
				})
				const hook = observeBrowserPipes(pipes)
				try {
					await browser.connect()
					const descendant = await fake.descendant()
					expect(pipes.size).toBe(1)
					await browser[method]()
					expect(isRunning(descendant)).toBe(true)
					await waitForCondition(
						'the owned browser stderr pipe is closed',
						() => pipes.size === 0,
						{
							budget: 1000,
							interval: 20,
						},
					)
				} finally {
					try {
						await browser.destroy()
					} finally {
						hook.disable()
					}
				}
			},
		)

		it('terminates a cooperative launched process completely on destroy', async () => {
			const fake = createFakeBrowserProcess({ serveCDP: true })
			const browser = createBrowser({
				executable: fake.executable,
				args: fake.args,
				cdp: { port: await reservePort() },
				timeout: 5000,
			})

			await browser.connect()
			expect(browser.status).toBe('connected')

			const pid = await fake.pid()
			expect(browser.pid).toBe(pid)

			await expect(browser.destroy()).resolves.toBeUndefined()

			expect(browser.pid).toBeUndefined()
			expect(browser.status).not.toBe('connected')
		})

		// The ignore-then-escalate path is only observable where SIGTERM is a
		// catchable signal a process can trap; see `COOPERATIVE_SIGTERM`.
		it.runIf(COOPERATIVE_SIGTERM)(
			'escalates the full process group to SIGKILL before destroy resolves',
			async () => {
				const fake = createFakeBrowserProcess({
					serveCDP: true,
					ignoreSIGTERM: true,
					descendant: true,
				})
				const browser = createBrowser({
					executable: fake.executable,
					args: fake.args,
					cdp: { port: await reservePort() },
					timeout: 5000,
				})

				await browser.connect()
				expect(browser.status).toBe('connected')

				const pid = await fake.pid()
				const descendant = await fake.descendant()
				expect(browser.pid).toBe(pid)

				await expect(browser.destroy()).resolves.toBeUndefined()

				expect(browser.pid).toBeUndefined()
				expect(browser.status).not.toBe('connected')
				expect(isRunning(descendant)).toBe(false)
			},
			15_000,
		)
	})

	// === host option

	describe('host option', () => {
		it('honors an explicit host for discovery and connection', async () => {
			server.value = await createCDPTestServer()
			server.required.list([])
			const browser = createBrowser({ cdp: { port: server.required.port, host: '127.0.0.1' } })

			const discovery = await browser.discover()
			expect(discovery.endpoint).toBe(server.required.endpoint)

			await browser.connect()
			expect(browser.status).toBe('connected')

			await browser.destroy()
		})

		it('skips context and connect events when destroy runs while Target.getTargets is pending', async () => {
			server.value = await createCDPTestServer()
			server.required.hold('Target.getTargets')
			server.required.script('Target.attachToTarget', { sessionId: 'sync-session' })
			server.required.script('Page.enable', {})
			server.required.script('Runtime.enable', {})
			server.required.script('Target.detachFromTarget', {})
			const contexts = createRecorder<[BrowserContextInterface]>()
			const connects = createRecorder<[string]>()
			const browser = createBrowser({
				cdp: { endpoint: server.required.endpoint },
				on: {
					context: contexts.handler,
					connect: connects.handler,
				},
			})

			const connecting = browser.connect()
			await waitForCondition('Target.getTargets was sent', () =>
				server.required.received.some((request) => request.method === 'Target.getTargets'),
			)
			const request = requireValue(
				server.required.received.find((entry) => entry.method === 'Target.getTargets'),
			)
			const destroying = browser.destroy()
			server.required.reply(request.id, {
				targetInfos: [{ targetId: 'page-1', type: 'page', title: 'Blank', url: 'about:blank' }],
			})

			await expect(connecting).rejects.toMatchObject({ code: 'CLOSED' })
			await destroying
			expect(contexts.count).toBe(0)
			expect(connects.count).toBe(0)
			expect(browser.contexts()).toEqual([])
			expect(browser.status).not.toBe('connected')
		})
	})
})
