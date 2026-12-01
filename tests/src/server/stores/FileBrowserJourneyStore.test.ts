import { BrowserFixtureValue } from '../../../setup.js'
import type { ScratchInterface } from '@orkestrel/test/server'
import { BrowserJourneyToolset } from '../../../../src/core/BrowserJourneyToolset.js'
import { afterEach, describe, it, expect } from 'vitest'
import { watch } from 'node:fs'
import { mkdir, rename, readFile, readdir, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
	BROWSER_JOURNEY_FIXTURE,
	BROWSER_RUN_FIXTURE,
	createBrowserJourneyFixture,
	createBrowserViewDouble,
} from '../../../setup.js'
import { requireValue } from '@orkestrel/test'
import {
	createScratch,
	createLink,
	supportsFileLinks,
	supportsDirectoryLinks,
} from '@orkestrel/test/server'
import { BrowserToolset } from '@src/core'
import {
	createFileBrowserJourneyStore,
	FileBrowserJourneyStore,
	FileBrowserRunStore,
	formatBrowserLockEntry,
} from '@src/server'
import { FileBrowserStore } from '../../../../src/server/stores/FileBrowserStore.js'
import { BROWSER_JOURNEY_STORE_CASES } from '../../../setup.js'
import { BROWSER_FILESYSTEM_STORE_CASES } from '../../../setupServer.js'

const scratches: ScratchInterface[] = []

describe('FileBrowserJourneyStore suite', () => {
	afterEach(() => {
		for (const scratch of scratches.splice(0)) scratch.destroy()
	})
	describe('journey store', () => {
		it.for(BROWSER_JOURNEY_STORE_CASES)('runs $title', async (entry, context) => {
			for await (const received of entry.run(() => {
				const scratch = createScratch()
				scratches.push(scratch)
				return new FileBrowserJourneyStore({ root: scratch.path })
			})) {
				for (const observation of [received].filter((value) => value.comparison === 'identity')) {
					expect(observation.actual).toBe(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'different')) {
					expect(observation.actual).not.toBe(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'equal')) {
					expect(observation.actual).toEqual(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'object')) {
					expect(observation.actual).toMatchObject(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'contains')) {
					expect(observation.actual).toContain(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'length')) {
					expect(observation.actual).toHaveLength(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'maximum')) {
					expect(observation.actual).toBeLessThanOrEqual(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'undefined')) {
					expect(observation.actual).toBeUndefined()
				}
				for (const observation of [received].filter((value) => value.comparison === 'defined')) {
					expect(observation.actual).toBeDefined()
				}
				for (const observation of [received].filter((value) => value.comparison === 'match')) {
					expect(observation.actual).toMatch(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'rejected')) {
					expect(observation.actual).toHaveLength(1)
					const [result] = observation.actual
					expect(result?.status).toBe('rejected')
					if (result?.status !== 'rejected') throw new Error('The store call did not reject')
					expect(result.reason).toMatchObject(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'thrown')) {
					expect(observation.actual).toHaveLength(1)
					const [result] = observation.actual
					expect(result?.status).toBe('rejected')
					if (result?.status !== 'rejected') throw new Error('The store call did not reject')
					expect(() => {
						throw result.reason
					}).toThrow(observation.expected)
				}
				for (const observation of [received].filter((value) => value.comparison === 'path')) {
					expect(observation.actual).toHaveLength(1)
					const [result] = observation.actual
					expect(result?.status).toBe('rejected')
					if (result?.status !== 'rejected') throw new Error('The store call did not reject')
					expect(result.reason).toMatchObject({
						code: observation.expected.code,
						message: expect.stringContaining(observation.expected.path),
					})
				}
				for (const observation of [received].filter((value) => value.comparison === 'access')) {
					expect(observation.actual).toEqual({
						uid: observation.expected.uid,
						gid: observation.expected.gid,
						outcomes: observation.expected.paths.map((path) => ({
							status: 'rejected',
							code: 'STORE_ACCESS',
							message: expect.stringContaining(path),
						})),
					})
				}
				context.skip(
					received.comparison === 'skip' && received.actual,
					received.comparison === 'skip' ? received.expected : undefined,
				)
			}
		})
	})
	describe('file store filesystem contracts', () => {
		it.for(BROWSER_FILESYSTEM_STORE_CASES)(
			'runs $title',
			{ timeout: 15_000 },
			async (entry, context) => {
				for await (const received of entry.run()) {
					for (const observation of [received].filter((value) => value.comparison === 'identity')) {
						expect(observation.actual).toBe(observation.expected)
					}
					for (const observation of [received].filter(
						(value) => value.comparison === 'different',
					)) {
						expect(observation.actual).not.toBe(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'equal')) {
						expect(observation.actual).toEqual(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'object')) {
						expect(observation.actual).toMatchObject(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'contains')) {
						expect(observation.actual).toContain(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'length')) {
						expect(observation.actual).toHaveLength(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'maximum')) {
						expect(observation.actual).toBeLessThanOrEqual(observation.expected)
					}
					for (const observation of [received].filter(
						(value) => value.comparison === 'undefined',
					)) {
						expect(observation.actual).toBeUndefined()
					}
					for (const observation of [received].filter((value) => value.comparison === 'defined')) {
						expect(observation.actual).toBeDefined()
					}
					for (const observation of [received].filter((value) => value.comparison === 'match')) {
						expect(observation.actual).toMatch(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'rejected')) {
						expect(observation.actual).toHaveLength(1)
						const [result] = observation.actual
						expect(result?.status).toBe('rejected')
						if (result?.status !== 'rejected') throw new Error('The store call did not reject')
						expect(result.reason).toMatchObject(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'thrown')) {
						expect(observation.actual).toHaveLength(1)
						const [result] = observation.actual
						expect(result?.status).toBe('rejected')
						if (result?.status !== 'rejected') throw new Error('The store call did not reject')
						expect(() => {
							throw result.reason
						}).toThrow(observation.expected)
					}
					for (const observation of [received].filter((value) => value.comparison === 'path')) {
						expect(observation.actual).toHaveLength(1)
						const [result] = observation.actual
						expect(result?.status).toBe('rejected')
						if (result?.status !== 'rejected') throw new Error('The store call did not reject')
						expect(result.reason).toMatchObject({
							code: observation.expected.code,
							message: expect.stringContaining(observation.expected.path),
						})
					}
					for (const observation of [received].filter((value) => value.comparison === 'access')) {
						expect(observation.actual).toEqual({
							uid: observation.expected.uid,
							gid: observation.expected.gid,
							outcomes: observation.expected.paths.map((path) => ({
								status: 'rejected',
								code: 'STORE_ACCESS',
								message: expect.stringContaining(path),
							})),
						})
					}
					context.skip(
						received.comparison === 'skip' && received.actual,
						received.comparison === 'skip' ? received.expected : undefined,
					)
				}
			},
		)
	})

	describe('toolset file listing', () => {
		it('serializes a name across instances before entering the filesystem lock', async () => {
			const scratch = createScratch()
			const entered = Promise.withResolvers<void>()
			const release = Promise.withResolvers<void>()
			const first = new FileBrowserStore({ root: scratch.path })
			const second = new FileBrowserStore({ root: scratch.path })
			const path = join(scratch.path, 'same', 'journey.lock')
			const finished = new BrowserFixtureValue(false)
			const holding = first.lock(path, async () => {
				entered.resolve()
				await release.promise
				return 'first'
			})
			await entered.promise
			const queued = second
				.lock(path, async () => 'second')
				.then(
					(value) => {
						finished.value = true
						return value
					},
					(error) => {
						finished.value = true
						return error
					},
				)
			try {
				// An independent name can finish while this one waits for its process-local owner.
				await second.lock(join(scratch.path, 'other', 'journey.lock'), async () => undefined)
				expect(finished.value).toBe(false)
				release.resolve()
				await expect(holding).resolves.toBe('first')
				await expect(queued).resolves.toBe('second')
			} finally {
				release.resolve()
				await Promise.allSettled([holding, queued])
				scratch.destroy()
			}
		})
		it('`forget` removes file runs and captures, frees the name, and retains its revision', async () => {
			const scratch = createScratch()
			const store = new FileBrowserJourneyStore({ root: scratch.path })
			const runs = new FileBrowserRunStore({ root: scratch.path, limit: 1 })
			const toolset = new BrowserToolset(createBrowserViewDouble())
			const journeys = new BrowserJourneyToolset(toolset, { store, runs })
			await toolset.start()
			try {
				await store.set(BROWSER_JOURNEY_FIXTURE)
				const slot = await runs.create('add-kettle')
				await runs.set({ ...BROWSER_RUN_FIXTURE, id: slot.id })
				await runs.capture(slot, 's1.png', new Uint8Array([137, 80]))
				expect(
					await toolset.tools.execute({
						id: 'forget',
						name: 'forget',
						arguments: { journey: 'add-kettle' },
					}),
				).toMatchObject({
					success: true,
					value: 'Forgot add-kettle and its 1 run; the name is free to record again.',
				})
				expect(await store.get('add-kettle')).toBeUndefined()
				expect((await runs.list('add-kettle')).entries).toEqual([])
				await expect(readFile(join(requireValue(slot.directory), 's1.png'))).rejects.toMatchObject({
					code: 'ENOENT',
				})
				expect(
					await toolset.tools.execute({
						id: 'record',
						name: 'record',
						arguments: { journey: 'add-kettle' },
					}),
				).toMatchObject({ success: true })
				await toolset.tools.execute({ id: 'wait', name: 'wait', arguments: { text: 'Ready' } })
				await toolset.tools.execute({
					id: 'save',
					name: 'save',
					arguments: { description: 'Check again' },
				})
				expect((await store.get('add-kettle'))?.revision).toBe(2)
			} finally {
				await journeys.destroy()
				await toolset.destroy()
				scratch.destroy()
			}
		})
		it('`forget` renders a held lock refusal without removing the journey or runs', async () => {
			const scratch = createScratch()
			const store = new FileBrowserJourneyStore({ root: scratch.path })
			const runs = new FileBrowserRunStore({ root: scratch.path })
			const toolset = new BrowserToolset(createBrowserViewDouble())
			const journeys = new BrowserJourneyToolset(toolset, { store, runs })
			try {
				const saved = await store.set(BROWSER_JOURNEY_FIXTURE)
				const slot = await runs.create('add-kettle')
				await runs.set({ ...BROWSER_RUN_FIXTURE, id: slot.id })
				const lock = join(scratch.path, 'add-kettle', 'journey.lock')
				const holder = join(
					lock,
					formatBrowserLockEntry(process.pid, '11111111-1111-4111-8111-111111111111'),
				)
				await mkdir(lock)
				await writeFile(holder, '')
				try {
					await expect(
						requireValue(toolset.tools.tool('forget')).execute(
							{ journey: 'add-kettle' },
							{ signal: new AbortController().signal },
						),
					).rejects.toMatchObject({ code: 'STORE_LOCKED' })
					expect(
						await toolset.tools.execute({
							id: 'forget',
							name: 'forget',
							arguments: { journey: 'add-kettle' },
						}),
					).toMatchObject({
						success: false,
						error: 'Journey add-kettle is locked; call forget again.',
					})
				} finally {
					await unlink(holder)
					await rmdir(lock)
				}
				expect(await store.get('add-kettle')).toEqual(saved)
				expect((await runs.list('add-kettle')).entries.map((run) => run.id)).toEqual([slot.id])
				expect(
					await toolset.tools.execute({
						id: 'retry',
						name: 'forget',
						arguments: { journey: 'add-kettle' },
					}),
				).toMatchObject({ success: true })
			} finally {
				await journeys.destroy()
				await toolset.destroy()
				scratch.destroy()
			}
		})
		it('`edit` resolves every store page before defaulting to the only saved journey', async () => {
			const scratch = createScratch()
			const store = createFileBrowserJourneyStore({ root: scratch.path, limit: 1 })
			const toolset = new BrowserToolset(createBrowserViewDouble(), { journeys: { store } })
			try {
				await toolset.start()
				for (const name of ['first-flow', 'last-flow'])
					await store.set(createBrowserJourneyFixture(undefined, { name }))
				const edit = requireValue(toolset.tools.tool('edit'))
				const args = {
					edits: [{ operation: 'update', id: 's1', arguments: { text: 'Changed' } }],
				}
				const context = { signal: new AbortController().signal }
				await expect(edit.execute(args, context)).rejects.toMatchObject({
					code: 'ARGUMENT',
					message:
						'Edit requires journey, one of "first-flow", "last-flow"; call edit with that name beside edits.',
				})
				for (const name of ['first-flow', 'last-flow'])
					expect((await store.get(name))?.revision).toBe(1)
				await store.delete('last-flow')
				expect(await edit.execute(args, context)).toContain('Edited first-flow.')
				expect((await store.get('first-flow'))?.journey.steps[0]?.arguments).toEqual({
					text: 'Changed',
				})
			} finally {
				await toolset.destroy()
				scratch.destroy()
			}
		})
		it('prevents edit defaulting and adds no choice name for unreadable saved journeys', async () => {
			const scratch = createScratch()
			const store = createFileBrowserJourneyStore({ root: scratch.path, limit: 1 })
			const toolset = new BrowserToolset(createBrowserViewDouble(), { journeys: { store } })
			try {
				await toolset.start()
				await store.set(createBrowserJourneyFixture(undefined, { name: 'first-flow' }))
				scratch.write('last-flow/journey.json', '{')
				const edit = requireValue(toolset.tools.tool('edit'))
				const context = { signal: new AbortController().signal }
				await expect(edit.execute({ edits: [] }, context)).rejects.toMatchObject({
					code: 'ARGUMENT',
					message:
						'Edit requires journey, one of "first-flow"; call edit with that name beside edits.',
				})
				expect((await store.get('first-flow'))?.revision).toBe(1)
				await store.delete('first-flow')
				await expect(edit.execute({ edits: [] }, context)).rejects.toMatchObject({
					code: 'ARGUMENT',
					message: 'Edit requires journey, one of ; call edit with that name beside edits.',
				})
			} finally {
				await toolset.destroy()
				scratch.destroy()
			}
		})
		it('lists every readable journey exactly once across store pages and reports a repeated fault once', async () => {
			const scratch = createScratch()
			const toolset = new BrowserToolset(createBrowserViewDouble())
			const store = createFileBrowserJourneyStore({ root: scratch.path, limit: 1 })
			const journeys = new BrowserJourneyToolset(toolset, { store })
			try {
				for (const name of ['zebra', 'broken', 'alpine', 'harbor'])
					await store.set(createBrowserJourneyFixture(undefined, { name }))
				scratch.write('broken/journey.json', '{')
				const result = await toolset.tools.execute({
					id: 'listing',
					name: 'journeys',
					arguments: { from: 1 },
				})
				expect(result).toMatchObject({ success: true })
				if (!result.success || typeof result.value !== 'string')
					throw new Error('The journeys tool did not return a listing')
				expect(result.value).toBe(
					'journeys (7 lines)\n1: alpine "Check readiness"\n2: s1 wait "Ready"\n3: broken cannot be read: Malformed journey revision\n4: harbor "Check readiness"\n5: s1 wait "Ready"\n6: zebra "Check readiness"\n7: s1 wait "Ready"\n[lines 1–7 of 7; the whole listing]',
				)
			} finally {
				await journeys.destroy()
				await toolset.destroy()
				scratch.destroy()
			}
		})
	})

	describe('filesystem boundaries', () => {
		it.for(['root', 'journey', 'journey.json', 'revision', 'journey.lock'])(
			'refuses links at journey component %s',
			async (component, context) => {
				const scratch = createScratch()
				scratches.push(scratch)
				const root = join(scratch.path, 'root')
				await mkdir(root)
				const store = new FileBrowserJourneyStore({ root })
				const journey = createBrowserJourneyFixture()
				await store.set(journey)
				const path =
					component === 'root'
						? root
						: component === 'journey'
							? join(root, journey.name)
							: join(root, journey.name, component)
				for (const dir of component === 'journey.lock' ? [path] : []) await mkdir(dir)
				await rename(path, path + '-moved')
				const directory =
					component === 'root' || component === 'journey' || component === 'journey.lock'
				context.skip(
					!(directory ? supportsDirectoryLinks() : supportsFileLinks()),
					'The installed link capability probe cannot create and read this link category',
				)
				createLink(path, path + '-moved')
				await expect(store.set(journey, { revision: 1 })).rejects.toMatchObject({
					code: 'STORE_PATH',
				})
				await expect(store.delete(journey.name)).rejects.toMatchObject({
					code: 'STORE_PATH',
				})
			},
		)
		it('rolls back a journey replacement when cancellation prevents its counter write', async () => {
			const scratch = createScratch()
			scratches.push(scratch)
			const store = new FileBrowserJourneyStore({ root: scratch.path })
			const journey = createBrowserJourneyFixture()
			const saved = await store.set(journey)
			const controller = new AbortController()
			const directory = join(scratch.path, journey.name)
			const watcher = watch(directory, (_event, name) => {
				if (name === 'journey.json') controller.abort(new Error('counter write aborted'))
			})
			try {
				await expect(
					store.set(
						{ ...journey, description: 'Replacement' },
						{ revision: 1, ...{ signal: controller.signal } },
					),
				).rejects.toThrow('counter write aborted')
			} finally {
				watcher.close()
			}
			expect(await store.get(journey.name)).toEqual(saved)
			expect(await readFile(join(directory, 'revision'), 'utf8')).toBe('1')
			expect((await readdir(directory)).sort()).toEqual(['journey.json', 'revision'])
			expect((await store.set(journey, { revision: 1 })).revision).toBe(2)
		})
	})
})
