import type { BrowserInterface } from '@src/server'
import type { BrowserPageInterface, BrowserToolsetInterface } from '@src/core'
import type { FixtureServerInterface } from '../../setupServer.js'
import { BrowserFixtureValue, extractBrowserPage } from '../../setup.js'
import { scanBrowserLines } from '@src/core'
import { mkdirSync, writeFileSync } from 'node:fs'
import { renderBrowserLine } from '@src/core'
import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { createBrowser } from '@src/server'
import { createBrowserToolset } from '@src/core'
import { compileReadFunction } from '@src/core'
import { renderHTML } from '@orkestrel/html'
import { chromium } from 'playwright'
import { createToolManager } from '@orkestrel/tool'
import { createTeardown, requireValue, waitForCondition } from '@orkestrel/test'
import {
	createFixtureServer,
	createTempDirectory,
	requireDocumentBundle,
	reservePort,
} from '../../setupServer.js'
import {
	collectOutlinePairs,
	collectOutlineEntries,
	extractOutlineRows,
	requireDocumentToolset,
	requireOutlineReference,
	requireSystemBrowser,
	requireToolText,
	SERVICE_BROWSER_ARGS,
	SERVICE_DOCUMENT_READ,
	SERVICE_EDITABLE_HTML,
	SERVICE_TOGGLE_HTML,
} from '../../setupServices.js'
import {
	BROWSER_JOURNEY_FRAME_HTML,
	BROWSER_JOURNEY_FRAME_JOURNEY,
	CAPTURE_CASES,
	RENDERED_PAGE,
	RENDERED_SHADOW_EXPRESSION,
	WAIT_EXIT_HTML,
} from '../../setup.js'

describe('createBrowserToolset composed with a DOM view from dist against CDP on the same page', () => {
	const teardown = createTeardown()
	const fixtures = new BrowserFixtureValue<FixtureServerInterface | undefined>(undefined)
	const browser = new BrowserFixtureValue<BrowserInterface | undefined>(undefined)
	const port = new BrowserFixtureValue<number | undefined>(undefined)

	beforeAll(async () => {
		requireDocumentBundle()
		const server = await createFixtureServer()
		teardown.add(() => server.destroy())
		fixtures.value = server

		const profile = createTempDirectory('orkestrel-browser-profile-')
		teardown.add(() => profile.destroy())
		port.value = await reservePort()
		const launched = createBrowser({
			executable: requireSystemBrowser().executable,
			headless: true,
			profile: profile.path,
			args: [...SERVICE_BROWSER_ARGS],
			cdp: { port: port.required },
			timeout: 20_000,
		})
		teardown.add(() => launched.destroy())
		await launched.connect()
		browser.value = launched
	})

	afterAll(async () => {
		await teardown.destroy()
	})

	describe('on a fresh document page', () => {
		const toolsets: BrowserToolsetInterface[] = []
		const page = new BrowserFixtureValue<BrowserPageInterface | undefined>(undefined)

		beforeEach(async () => {
			page.value = await browser.required.create({ url: fixtures.required.url('/document') })
			await requireDocumentToolset(page.required)
		})

		afterEach(async () => {
			for (const toolset of toolsets.splice(0)) await toolset.destroy().catch(() => undefined)
			await page.required.close().catch(() => undefined)
		})

		// Audit repair 7
		it('joins inline text across both placements without crossing blocks or losing labels', async () => {
			await page.required.evaluate(
				`document.body.innerHTML = '<h2>A heading</h2><a href="/p3"><span>Cedar</span> Tea Tray</a><ul><li><b>Free</b> shipping</li></ul><p>First <b>ordinary</b> block</p><p>Second block</p><table><tr><td>Tea</td><td>41</td></tr></table><img alt="Tea tin"><label>Buyer<input value="Ada"></label><button>Save</button>'`,
			)
			const cdp = (await page.required.elements.outline()).lines
				.map(renderBrowserLine)
				.map((line) => line.replace(/e\d+/g, 'eREF'))
			mkdirSync('tmp/codex', { recursive: true })
			writeFileSync(
				'tmp/codex/reading-joining-source.json',
				JSON.stringify(await page.required.accessibility.snapshot(), null, 2),
			)
			const dom = await page.required.evaluate(
				`(async () => (await documentToolset.view.elements.outline()).lines.map(line => line.spans.map(span => span.text).join('')).map(line => line.replace(/e\\d+/g, 'eREF')))()`,
			)
			expect(cdp).toEqual([
				'## A heading',
				'link "Cedar Tea Tray" [ref=eREF] /p3',
				'- Free shipping',
				'First ordinary block',
				'Second block',
				'Tea | 41',
				'image "Tea tin"',
				'Buyer',
				'textbox "Buyer" [ref=eREF] value="Ada"',
				'button "Save" [ref=eREF]',
			])
			expect(dom).toEqual(cdp)
		})
		// Audit repair 13
		it('reconstructs every projected line through DOM continuation', async () => {
			await page.required.evaluate(
				`document.body.innerHTML = '<p>Ordinary paragraph with enough material to fill several windows.</p>'.repeat(250)`,
			)
			const result = await page.required.evaluate(`(async () => {
				const expected = (await documentToolset.view.elements.outline()).lines.map(line => line.spans.map(span => span.text).join(''))
				const windows = []
				for (;;) {
					const from = windows.at(-1)?.next ?? 1
					const text = await documentToolset.read({ from })
					if(text.length > 4000) throw new Error('Oversized DOM window')
					const lines = text.split('\\n').filter(line => /^\\d+: /.test(line)).map(line => line.replace(/^\\d+: /, ''))
					const next = /call read with from (\\d+) for more/.exec(text)
					windows.push({ lines, next: next === null ? undefined : Number(next[1]) })
					if(next === null) break
					if(Number(next[1]) <= from) throw new Error('Non-advancing footer')
				}
				const actual = windows.flatMap(window => window.lines)
				return { equal: JSON.stringify(actual) === JSON.stringify(expected), count: actual.length, windows: windows.length }
			})()`)
			expect(result).toMatchObject({ equal: true, count: 250, windows: expect.any(Number) })
		})

		it.each(['CDP', 'DOM'])(
			'records the hidden-tab transition limit and settles a removal in the %s placement',
			async (placement) => {
				const view = page.required
				await view.evaluate(`document.body.innerHTML = ${JSON.stringify(WAIT_EXIT_HTML)}`)
				await view.evaluate(`import('/dist/src/browser/index.js').then(({createBrowserDOMView}) => {
					globalThis.hiddenView = createBrowserDOMView({document, own: true})
				})`)
				await view.wait('Saved to drafts')
				await view.evaluate(
					'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
				)
				const front = await browser.required.create({ url: fixtures.required.url('/form') })
				try {
					await front.send('Page.bringToFront')
					expect(await front.evaluate('document.visibilityState')).toBe('visible')
					expect(await view.evaluate('document.visibilityState')).toBe('hidden')
					await view.evaluate(`(() => {
						globalThis.hiddenEnd = null
						document.getElementById('toast').addEventListener('transitionend', () => { globalThis.hiddenEnd = performance.now() }, {once: true})
						return true
					})()`)
					const start = performance.now()
					const waiting = (
						placement === 'CDP'
							? view.wait('Saved to drafts', { absent: true, timeout: 5_000 })
							: view.evaluate(
									"hiddenView.wait('Saved to drafts', {absent: true, timeout: 5000}).then(() => 'done')",
								)
					).then(
						() => 'done',
						(error: unknown) => error,
					)
					await view.evaluate("document.getElementById('toast').classList.remove('shown')")
					const outcome = await waiting
					const elapsed = performance.now() - start
					const reading =
						await view.evaluate(`({visibility: document.visibilityState, text: document.body.innerText,
						ended: hiddenEnd, style: getComputedStyle(document.getElementById('toast')).visibility})`)
					console.log('hidden transition', { placement, elapsed, outcome, reading })
					expect(outcome).toBeInstanceOf(Error)
					expect(elapsed).toBeGreaterThanOrEqual(5_000)
					expect(reading).toEqual({ visibility: 'hidden', text: '', ended: null, style: 'hidden' })
					await view.evaluate("document.getElementById('toast').classList.add('shown')")
					await view.wait('Saved to drafts')
					const removed = (
						placement === 'CDP'
							? view.wait('Saved to drafts', { absent: true, timeout: 5_000 })
							: view.evaluate(
									"hiddenView.wait('Saved to drafts', {absent: true, timeout: 5000}).then(() => 'done')",
								)
					).then(
						() => 'done',
						(error: unknown) => error,
					)
					await view.evaluate('new Promise(resolve => setTimeout(resolve, 0))')
					const removal = performance.now()
					await view.evaluate("document.getElementById('toast').remove()")
					const result = await removed
					console.log('hidden removal', { placement, elapsed: performance.now() - removal, result })
					expect(result).toBe('done')
					expect(performance.now() - removal).toBeLessThan(3_000)
					await view.evaluate(`document.body.innerHTML = ${JSON.stringify(WAIT_EXIT_HTML)}`)
					await view.wait('Saved to drafts')
					const finished = (
						placement === 'CDP'
							? view.wait('Saved to drafts', { absent: true, timeout: 5_000 })
							: view.evaluate(
									"hiddenView.wait('Saved to drafts', {absent: true, timeout: 5000}).then(() => 'done')",
								)
					).then(
						() => 'done',
						(error: unknown) => error,
					)
					await view.evaluate(`(() => {
						document.getElementById('toast').classList.remove('shown')
						setTimeout(() => document.getElementById('toast').dispatchEvent(new Event('transitionend', {bubbles: true})), 350)
						return true
					})()`)
					const delivered = performance.now()
					const completion = await finished
					console.log('hidden delivered event', {
						placement,
						elapsed: performance.now() - delivered,
						completion,
					})
					expect(completion).toBe('done')
					expect(performance.now() - delivered).toBeLessThan(3_000)
				} finally {
					await view.evaluate('hiddenView.destroy()')
					await front.close()
				}
			},
		)
		it.each(CAPTURE_CASES)(
			'captures $name through public CDP and DOM reads',
			async ({ html, edit, text }) => {
				await page.required.evaluate(
					`(()=>{document.body.innerHTML=${JSON.stringify(html)};${edit};return true})()`,
				)
				const cdp = await page.required.read()
				const dom = await page.required.evaluate(
					`(async () => { const {createBrowserDOMView}=await import('/dist/src/browser/index.js');const view=createBrowserDOMView({document,own:true});try { const reading=await view.read();return [reading.markdown().text,reading.markdown({distill:false}).text,reading.text().text,reading.text({distill:false}).text].map(text=>text.replace(/\\s+/g,' ').trim()) } finally {view.destroy()} })()`,
				)
				expect(dom).toEqual([text, text, text, text])
				for (const distill of [true, false]) {
					expect(cdp.markdown({ distill }).text.replace(/\s+/g, ' ').trim()).toBe(text)
					expect(cdp.text({ distill }).text.replace(/\s+/g, ' ').trim()).toBe(text)
				}
				expect(renderHTML(cdp.html.document)).not.toMatch(
					/private-default|private-edited|hidden-payload|fakepath/,
				)
			},
		)

		it('captures direct roots, hidden ancestors, shadow hosts, and child frames', async () => {
			await page.required.evaluate(
				`(()=>{document.body.innerHTML=${JSON.stringify(RENDERED_PAGE)};${RENDERED_SHADOW_EXPRESSION};return true})()`,
			)
			for (const [css, expected] of [
				['#region', 'Region shown'],
				['#hidden-child', ''],
			]) {
				const element = requireValue(
					(await page.required.elements.find({ css: requireValue(css) }))[0],
				)
				expect((await element.read()).text().text.trim()).toBe(expected)
			}
			expect(
				await page.required.evaluate(
					`(${compileReadFunction()})(document.querySelector('#hidden-host').shadowRoot.querySelector('p')).html`,
				),
			).toBe('')
			await page.required.evaluate(
				`(()=>{document.body.innerHTML='<p>Outside text</p><button>Inside text</button>';return true})()`,
			)
			expect(
				(await requireValue((await page.required.elements.find({ css: 'button' }))[0]).read())
					.text()
					.text.trim(),
			).toBe('Inside text')
			await page.required.evaluate(
				`new Promise(resolve=>{const frame=document.createElement('iframe');frame.onload=()=>resolve(true);frame.srcdoc='<form>Frame prose<input value="Frame value"><input type="password" value="private-frame"><input type="hidden" value="hidden-payload"></form>';document.body.append(frame)})`,
			)
			const frame = requireValue(
				(await page.required.frames()).find((candidate) => candidate.parent !== undefined),
			)
			expect((await frame.read()).text().text.replace(/\s+/g, ' ').trim()).toBe(
				'Frame prose Frame value',
			)
			expect(renderHTML((await frame.read()).html.document)).not.toMatch(
				/private-frame|hidden-payload/,
			)
		})

		it('keeps read tool parity as a stylesheet-hidden panel becomes shown', async () => {
			await page.required.evaluate(
				`(()=>{document.body.innerHTML='<style>.toast:not(.show){display:none}</style><p>Public prose</p><div class="toast">Toast body dismissed</div>';return true})()`,
			)
			const tools = createToolManager()
			const toolset = createBrowserToolset(page.required, { tools })
			toolsets.push(toolset)
			await toolset.start()
			for (const shown of [false, true]) {
				await page.required.evaluate(
					`document.querySelector('.toast').classList.toggle('show',${shown})`,
				)
				const cdp = requireToolText(
					await tools.execute({
						id: 'read',
						name: 'read',
						arguments: { from: 1, search: 'the page' },
					}),
				)
				const dom = requireToolText(
					await page.required.evaluate(
						`documentToolset.tools.execute({id:'read',name:'read',arguments:{from:1,search:'the page'}})`,
					),
				)
				expect(dom).toBe(cdp)
				expect(cdp.includes('Toast body dismissed')).toBe(shown)
			}
		})

		it('omits a number during an invalid edit without substituting its placeholder', async () => {
			await page.required.evaluate(
				`document.body.innerHTML='<input type="number" placeholder="Guessed number">'`,
			)
			const connection = await chromium.connectOverCDP(`http://127.0.0.1:${port.required}`)
			const target = requireValue(
				connection
					.contexts()[0]
					?.pages()
					.find((candidate) => candidate.url() === page.required.url),
			)
			await target.locator('input').pressSequentially('1e')
			expect(
				await target
					.locator('input')
					.evaluate((element) => element instanceof HTMLInputElement && element.validity.badInput),
			).toBe(true)
			expect((await page.required.read()).text().text).toBe('')
			expect(
				await page.required.evaluate(
					`(async()=>{const {readBrowserCapture}=await import('/dist/src/browser/index.js');const {createBrowserContent}=await import('/dist/src/core/index.js');return createBrowserContent(readBrowserCapture(document.documentElement)).text().text})()`,
				),
			).toBe('')
		})

		it('imports inertly without requests, constructors, or live writes in both worlds', async () => {
			const connection = await chromium.connectOverCDP(`http://127.0.0.1:${port.required}`)
			const target = requireValue(
				connection
					.contexts()[0]
					?.pages()
					.find((candidate) => candidate.url() === page.required.url),
			)
			const cdp = await target.context().newCDPSession(target)
			try {
				await target.evaluate("import('/dist/src/browser/index.js')")
				await cdp.send('Network.enable')
				await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
				const requests: string[] = []
				const pending = new Set<string>()
				cdp.on('Network.requestWillBeSent', (event) => {
					requests.push(event.request.url)
					if (event.request.url.includes('/capture-')) pending.add(event.requestId)
				})
				cdp.on('Network.loadingFinished', (event) => pending.delete(event.requestId))
				cdp.on('Network.loadingFailed', (event) => pending.delete(event.requestId))
				await target.evaluate(
					`window.captureCount=0;customElements.define('capture-card',class extends HTMLElement{constructor(){super();window.captureCount++}})`,
				)
				const tree = await cdp.send('Page.getFrameTree')
				const world = await cdp.send('Page.createIsolatedWorld', {
					frameId: tree.frameTree.frame.id,
					worldName: 'capture-proof',
				})
				for (const contextId of [undefined, world.executionContextId]) {
					requests.length = 0
					await target.evaluate(
						`document.body.innerHTML='<img src="/capture-image"><img srcset="/capture-srcset 1x"><picture><source srcset="/capture-picture 1x"><img></picture><video src="/capture-video" poster="/capture-poster"></video><audio src="/capture-audio"></audio><input type="image" src="/capture-input"><object data="/capture-object"></object><link rel="preload" as="image" href="/capture-preload"><capture-card></capture-card>'.replaceAll('/capture-','/capture-${contextId ?? 'main'}-');window.captureMutations=0;window.captureObserver=new MutationObserver(records=>window.captureMutations+=records.length);captureObserver.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})`,
					)
					await waitForCondition(
						'live capture fixture requests',
						() => requests.filter((url) => url.includes('/capture-')).length >= 9,
					)
					await waitForCondition('live capture fixture responses', () => pending.size === 0)
					await target.evaluate('captureMutations=0;captureObserver.takeRecords()')
					requests.length = 0
					const before = await target.evaluate(
						'({count:captureCount,html:document.documentElement.outerHTML})',
					)
					const expression =
						contextId === undefined
							? `(async()=>{const {readBrowserCapture}=await import('/dist/src/browser/index.js');return readBrowserCapture(document.documentElement).html.length})()`
							: `(${compileReadFunction()})().html.length`
					const capture = await cdp.send('Runtime.evaluate', {
						expression,
						awaitPromise: true,
						returnByValue: true,
						...(contextId === undefined ? {} : { contextId }),
					})
					expect(capture.exceptionDetails).toBeUndefined()
					await target.evaluate(
						`fetch('/capture-sentinel-${contextId ?? 'main'}').then(response=>response.text())`,
					)
					await waitForCondition(
						'post-capture sentinel response',
						() => requests.some((url) => url.includes('/capture-sentinel-')) && pending.size === 0,
					)
					expect(
						requests.filter(
							(url) => url.includes('/capture-') && !url.includes('/capture-sentinel-'),
						),
					).toEqual([])
					expect(
						await target.evaluate('({count:captureCount,html:document.documentElement.outerHTML})'),
					).toEqual(before)
					expect(
						await target.evaluate('captureMutations+captureObserver.takeRecords().length'),
					).toBe(0)
					await cdp.send('Runtime.evaluate', {
						expression: 'document.documentElement.cloneNode(true)',
						...(contextId === undefined ? {} : { contextId }),
					})
					await waitForCondition('active clone control request', () =>
						requests.some(
							(url) => url.includes('/capture-') && !url.includes('/capture-sentinel-'),
						),
					)
					expect(
						await target.evaluate('({count:captureCount,html:document.documentElement.outerHTML})'),
					).not.toEqual(before)
				}
			} finally {
				await cdp.detach()
			}
		})

		it('lists the same interactive (role, name) set in the DOM reading as the CDP outline of the same page', async () => {
			const dom = requireToolText(await page.required.evaluate(SERVICE_DOCUMENT_READ))
			const cdp = (await page.required.elements.outline()).lines.map(renderBrowserLine).join('\n')

			expect(collectOutlinePairs(cdp)).toStrictEqual([
				'button "Apply"',
				'checkbox "Gift wrap"',
				'link "Delivery desk"',
				'textbox "Message"',
			])
			expect(collectOutlinePairs(dom)).toStrictEqual(collectOutlinePairs(cdp))
		})

		it('lists the same match rows in the DOM reading as the CDP outline search of the same page', async () => {
			const search = 'Gift wrap checkbox'
			const cdp = await page.required.elements.outline()
			expect(
				collectOutlinePairs(
					scanBrowserLines(cdp.lines, search)
						.map((number) => cdp.lines[number - 1])
						.filter((line) => line !== undefined)
						.map(renderBrowserLine)
						.join('\n'),
				),
			).toStrictEqual(['checkbox "Gift wrap"'])
			const dom = requireToolText(
				await page.required.evaluate(
					`documentToolset.tools.execute({ id: 'reading', name: 'read', arguments: { from: 1, search: ${JSON.stringify(search)} } })`,
				),
			)
			const matches = scanBrowserLines(cdp.lines, search)
			expect(dom).toContain(`2 lines match ${JSON.stringify(search)}: ${matches.join(', ')}`)
			expect(collectOutlinePairs(dom)).toContain('checkbox "Gift wrap"')
		})

		it('ends a DOM click receipt with (untrusted event) and records isTrusted false, while a CDP click receipt on the same page carries no marker and records isTrusted true', async () => {
			const reading = requireToolText(
				await page.required.evaluate(
					"documentToolset.tools.execute({ id: 'reading', name: 'read', arguments: { from: 1, search: 'gift wrap' } })",
				),
			)
			const wrap = requireOutlineReference(reading, 'checkbox', 'Gift wrap')
			const clicked = requireToolText(
				await page.required.evaluate(
					`documentToolset.tools.execute({ id: 'click', name: 'click', arguments: { ref: ${JSON.stringify(wrap)} } })`,
				),
			)
			expect(clicked.split('\n', 1)[0]).toBe(
				`Clicked checkbox "Gift wrap" [ref=${wrap}]. (untrusted event)`,
			)
			expect(await page.required.evaluate('document.body.dataset.trusted')).toBe('false')
			expect(await page.required.evaluate("document.getElementById('wrap').checked")).toBe(true)

			const tools = createToolManager()
			const toolset = createBrowserToolset(page.required, { tools })
			toolsets.push(toolset)
			await toolset.start()
			const reference = requireOutlineReference(
				requireToolText(
					await tools.execute({
						id: 'reading',
						name: 'read',
						arguments: { from: 1, search: 'gift wrap' },
					}),
				),
				'checkbox',
				'Gift wrap',
			)
			const trusted = requireToolText(
				await tools.execute({ id: 'click', name: 'click', arguments: { ref: reference } }),
			)
			expect(trusted.split('\n', 1)[0]).toBe(`Clicked checkbox "Gift wrap" [ref=${reference}].`)
			expect(trusted).not.toContain('(untrusted event)')
			expect(await page.required.evaluate('document.body.dataset.trusted')).toBe('false true')
			expect(await page.required.evaluate("document.getElementById('wrap').checked")).toBe(false)
		})

		it('outlines editable regions by role and types into none of them, refusing the role="textbox" region UNTRUSTED and the rest by role', async () => {
			await page.required.evaluate(
				`(() => { document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(SERVICE_EDITABLE_HTML)}); return true })()`,
			)
			const reading = requireToolText(await page.required.evaluate(SERVICE_DOCUMENT_READ))
			const message = requireOutlineReference(reading, 'textbox', 'Message')
			const notes = requireOutlineReference(reading, 'textbox', 'Notes')
			const bold = requireOutlineReference(reading, 'button', 'Bold')
			const coupon = requireOutlineReference(reading, 'button', 'Coupon')
			expect(extractBrowserPage(reading).body).toContain(
				[
					'Plain notes',
					`textbox "Notes" [ref=${notes}]`,
					'Draft',
					`button "Bold" [ref=${bold}]`,
					`button "Coupon" [ref=${coupon}]`,
				].join('\n'),
			)
			expect(extractOutlineRows(reading).map((row) => row.name)).not.toContain('Plain notes')

			const refused = await page.required.evaluate(
				`documentToolset.tools.execute([${[notes, bold, coupon]
					.map(
						(reference) =>
							`{ id: '${reference}', name: 'type', arguments: { ref: '${reference}', text: 'kettle' } }`,
					)
					.join(', ')}])`,
			)
			expect(refused).toMatchObject([
				{
					success: false,
					error: `Element textbox "Notes" [ref=${notes}] is contenteditable, which an untrusted event cannot type into.`,
				},
				{
					success: false,
					error: `Element button "Bold" [ref=${bold}] takes no text; to type, use textbox "Message" [ref=${message}] or textbox "Notes" [ref=${notes}].`,
				},
				{
					success: false,
					error: `Element button "Coupon" [ref=${coupon}] takes no text; to type, use textbox "Message" [ref=${message}] or textbox "Notes" [ref=${notes}].`,
				},
			])
			const expression = "document.querySelector('[role=textbox]').textContent"
			const content = await page.required.evaluate(expression)
			expect(content).toBe('')
		})

		it('replays a one-step click journey naming a same-origin child-frame button to complete, setting the frame marker and not the page marker', async () => {
			await page.required.evaluate(
				`new Promise((resolve) => { const frame = document.createElement('iframe'); frame.onload = resolve; frame.srcdoc = ${JSON.stringify(BROWSER_JOURNEY_FRAME_HTML)}; document.body.append(frame) })`,
			)
			const run = await page.required.evaluate(
				`import('/dist/src/core/index.js').then(async ({ createBrowserReplay }) => {
					const run = await createBrowserReplay(documentToolset, { journey: ${JSON.stringify(BROWSER_JOURNEY_FRAME_JOURNEY)} }).execute()
					return { outcome: run.outcome, steps: run.steps.map((step) => [step.id, step.outcome, step.result]) }
				})`,
			)

			expect(run).toEqual({
				outcome: 'complete',
				steps: [
					[
						's1',
						'done',
						expect.stringMatching(
							/^Clicked button "Save in frame" \[ref=e[1-9]\d*\]\. \(untrusted event\)$/u,
						),
					],
				],
			})
			expect(
				await page.required.evaluate(
					'document.querySelector("iframe").contentDocument.body.dataset.clicked',
				),
			).toBe('yes')
			expect(await page.required.evaluate('document.body.dataset.clicked ?? "none"')).toBe('none')
		})

		it('refuses a workspace without the built bundle before any page loads, naming npm run build', () => {
			const empty = createTempDirectory()

			expect(() => requireDocumentBundle(empty.path)).toThrow(
				'dist/src/browser/index.js and dist/src/core/index.js are absent; run npm run build',
			)
			expect(requireDocumentBundle()).toBeUndefined()
		})
	})

	describe('with toggle states appended to the document page', () => {
		const page = new BrowserFixtureValue<BrowserPageInterface | undefined>(undefined)
		const cdp = new BrowserFixtureValue<string | undefined>(undefined)
		const dom = new BrowserFixtureValue<string | undefined>(undefined)
		beforeAll(async () => {
			page.value = await browser.required.create({ url: fixtures.required.url('/document') })
			await requireDocumentToolset(page.required)
			await page.required.evaluate(
				`document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(SERVICE_TOGGLE_HTML)})`,
			)
			cdp.value = (await page.required.elements.outline()).lines.map(renderBrowserLine).join('\n')
			const entries = collectOutlineEntries(cdp.required)
			for (const entry of [
				'button "Toggle on" pressed=true',
				'button "Toggle off" pressed=false',
				'button "Toggle mixed" pressed=mixed',
				'button "Uppercase toggle" pressed=true',
				'button "Unknown toggle" pressed=true',
				'button "Spaced toggle" pressed=true',
				'button "Empty toggle"',
				'button "Undefined toggle"',
				'button "Mixed expansion" expanded=true',
				'button "Unknown expansion" expanded=true',
				'combobox "Native" value="Native chosen" expanded=false',
				'option "Native first" selected=false',
				'option "Native chosen" selected=true',
				'button "Disclosure" expanded=false',
				'link "Expanded link" /document expanded=true',
				'button "Plain toggle control"',
				'tab "Selected tab" selected=true',
				'tab "Unselected tab" selected=false',
				'tab "Default tab"',
				'treeitem "Selected treeitem" selected=true',
				'treeitem "Unselected treeitem" selected=false',
				'treeitem "Default treeitem"',
				'option "Selected option" selected=true',
				'option "Unselected option" selected=false',
				'option "Default option"',
				'option "Empty option"',
				'option "Undefined option"',
				'combobox "Override" value="Native false" expanded=false',
				'option "Native false" selected=false',
				'option "Native true" selected=true',
			]) {
				if (!entries.includes(entry)) throw new Error(`CDP state precondition missing: ${entry}`)
			}
			dom.value = requireToolText(await page.required.evaluate(SERVICE_DOCUMENT_READ))
		})
		afterAll(async () => {
			await page.required.close().catch(() => undefined)
		})
		it('keeps complete DOM rows equal to the CDP rows, including false and native overrides', () => {
			expect(collectOutlineEntries(dom.required)).toEqual(collectOutlineEntries(cdp.required))
		})
	})

	it('declares the lone tab selection difference between CDP and DOM', async () => {
		const page = await browser.required.create({ url: fixtures.required.url('/document') })
		try {
			await requireDocumentToolset(page)
			await page.evaluate(
				'document.querySelector("main").insertAdjacentHTML("beforeend", "<button role=tab>Lone tab</button>")',
			)
			expect(
				collectOutlineEntries(
					(await page.elements.outline()).lines.map(renderBrowserLine).join('\n'),
				),
			).toContain('tab "Lone tab" selected=false')
			const entries = collectOutlineEntries(
				requireToolText(await page.evaluate(SERVICE_DOCUMENT_READ)),
			)
			expect(entries).toContain('tab "Lone tab"')
			expect(entries).not.toContain('tab "Lone tab" selected=false')
		} finally {
			await page.close()
		}
	})

	it('declares the native summary row difference between CDP and DOM', async () => {
		const page = await browser.required.create({ url: fixtures.required.url('/document') })
		try {
			await requireDocumentToolset(page)
			await page.evaluate(
				'document.querySelector("main").insertAdjacentHTML("beforeend", "<details><summary>Delivery details</summary>Delivery instructions</details>")',
			)
			expect(
				collectOutlineEntries(
					(await page.elements.outline()).lines.map(renderBrowserLine).join('\n'),
				),
			).toContain('DisclosureTriangle "Delivery details" expanded=false')
			const dom = requireToolText(await page.evaluate(SERVICE_DOCUMENT_READ))
			expect(dom).toContain('Delivery details')
			expect(extractOutlineRows(dom).filter((row) => row.name === 'Delivery details')).toEqual([])
		} finally {
			await page.close()
		}
	})

	it('declares the lone treeitem role and state difference between CDP and DOM', async () => {
		const page = await browser.required.create({ url: fixtures.required.url('/document') })
		try {
			await requireDocumentToolset(page)
			await page.evaluate(
				'document.querySelector("main").insertAdjacentHTML("beforeend", "<div role=treeitem aria-expanded=true aria-selected=false>Lone treeitem</div>")',
			)
			const { nodes } = await page.accessibility.snapshot()
			const text = nodes.find((node) => node.role === 'StaticText' && node.name === 'Lone treeitem')
			expect(text).toBeDefined()
			const item = nodes.find((node) => node.id === text?.parent)
			expect(item).toMatchObject({ role: 'generic' })
			expect(item?.properties).not.toHaveProperty('pressed')
			expect(item?.properties).not.toHaveProperty('expanded')
			expect(item?.properties).not.toHaveProperty('selected')
			const cdp = (await page.elements.outline()).lines.map(renderBrowserLine).join('\n')
			expect(cdp).toContain('Lone treeitem')
			expect(extractOutlineRows(cdp).filter((row) => row.name === 'Lone treeitem')).toEqual([])
			expect(
				collectOutlineEntries(requireToolText(await page.evaluate(SERVICE_DOCUMENT_READ))),
			).toContain('treeitem "Lone treeitem" expanded=true selected=false')
		} finally {
			await page.close()
		}
	})

	describe('with a select appended to the document page', () => {
		const page = new BrowserFixtureValue<BrowserPageInterface | undefined>(undefined)
		const dom = new BrowserFixtureValue<string | undefined>(undefined)
		const cdp = new BrowserFixtureValue<string | undefined>(undefined)

		// Establishes, outside the inverted comparison, the started page, the appended select, both
		// outlines, and the complete CDP membership with its two option rows; a failure of any of
		// them fails the block.
		beforeAll(async () => {
			page.value = await browser.required.create({ url: fixtures.required.url('/document') })
			await requireDocumentToolset(page.required)
			await page.required.evaluate(
				"(() => { const label = document.createElement('label'); label.append('Box ', document.createElement('select')); label.lastChild.append(new Option('Small'), new Option('Large')); document.querySelector('main').append(label); return true })()",
			)
			dom.value = requireToolText(await page.required.evaluate(SERVICE_DOCUMENT_READ))
			cdp.value = (await page.required.elements.outline()).lines.map(renderBrowserLine).join('\n')
			const membership = [
				'button "Apply"',
				'checkbox "Gift wrap"',
				'combobox "Box"',
				'link "Delivery desk"',
				'option "Large"',
				'option "Small"',
				'textbox "Message"',
			]
			const listed = collectOutlinePairs(cdp.required)
			if (JSON.stringify(listed) !== JSON.stringify(membership))
				throw new Error(
					`Precondition failed: the CDP outline lists ${JSON.stringify(listed)}, not ${JSON.stringify(membership)}`,
				)
		})

		afterAll(async () => {
			await page.required.close().catch(() => undefined)
		})

		// `BrowserDOMElementManager` skips a `select` element's subtree after its combobox row, so the
		// DOM reading carries no `option` row, while the CDP outline lists one per option under it.
		it('lists the option rows of the select in the DOM reading as the CDP outline does', () => {
			expect(collectOutlinePairs(dom.required)).toStrictEqual(collectOutlinePairs(cdp.required))
		})
	})
})
