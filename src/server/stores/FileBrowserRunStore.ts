import type {
	BrowserRun,
	BrowserRunSlot,
	BrowserRunStoreInterface,
	BrowserStoreOptions,
	BrowserStorePageOptions,
	BrowserStorePage,
} from '@src/core'
import type { FileBrowserStoreOptions } from '../types.js'
import { lstat, readdir, rm, writeFile } from 'node:fs/promises'
import { isRecord, parseJSON } from '@orkestrel/contract'
import {
	BROWSER_JOURNEY_FORMAT_VERSION,
	BrowserError,
	generateBrowserRunId,
	validateBrowserJourneyName,
	validateBrowserRun,
	validateBrowserRunId,
} from '@src/core'
import {
	BROWSER_RUN_FILE,
	BROWSER_RUN_DIRECTORY,
	BROWSER_JOURNEY_LOCK_DIRECTORY,
} from '../constants.js'
import { translateBrowserStoreError } from '../helpers.js'
import { FileBrowserStore } from './FileBrowserStore.js'

/**
 * Persists runs and captures only in directories allocated by this instance.
 *
 * @remarks
 * Requires an existing root. Reopened stores can read and delete saved runs. Allocations of one
 * journey share a process-local queue across instances; the filesystem lock still refuses
 * conflicting mutations and allocations from another process.
 *
 * @example
 * ```ts
 * import { mkdtemp, rm } from 'node:fs/promises'
 * import { tmpdir } from 'node:os'
 * import { join } from 'node:path'
 * import { FileBrowserRunStore } from '@orkestrel/browser/server'
 *
 * const root = await mkdtemp(join(tmpdir(), 'runs-'))
 * const store = new FileBrowserRunStore({ root })
 * const slot = await store.create('check-ready')
 * await store.capture(slot, 's1.png', new Uint8Array([137, 80, 78, 71]))
 * await rm(root, { recursive: true })
 * ```
 */
export class FileBrowserRunStore implements BrowserRunStoreInterface {
	static readonly #allocations = new Map<string, Promise<void>>()
	readonly #files: FileBrowserStore
	readonly #slots = new WeakMap<BrowserRunSlot, string>()
	readonly #directories = new Set<string>()

	constructor(options: FileBrowserStoreOptions) {
		this.#files = new FileBrowserStore(options)
	}

	/** Saves a standalone PNG under the runs root without replacing an existing file. */
	async write(bytes: Uint8Array, options?: BrowserStoreOptions): Promise<string> {
		options?.signal?.throwIfAborted()
		const owned = new Uint8Array(bytes)
		const directory = await this.#files.allocate(
			this.#files.resolve(BROWSER_RUN_DIRECTORY),
			generateBrowserRunId,
			options,
		)
		const path = this.#files.resolve(directory.path, 'view.png')
		try {
			await this.#files.check(path, options)
			options?.signal?.throwIfAborted()
			await writeFile(path, owned, { flag: 'wx', signal: options?.signal })
			return path
		} catch (error) {
			options?.signal?.throwIfAborted()
			throw translateBrowserStoreError(path, error)
		}
	}

	/** Mints a run id for the journey and opens a slot for it. */
	async create(name: string, options?: BrowserStoreOptions): Promise<BrowserRunSlot> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(name)
		const path = this.#files.resolve(name, BROWSER_JOURNEY_LOCK_DIRECTORY)
		const previous = FileBrowserRunStore.#allocations.get(path)
		const allocation = Promise.withResolvers<void>()
		FileBrowserRunStore.#allocations.set(path, allocation.promise)
		try {
			await previous
			options?.signal?.throwIfAborted()
			return await this.#files.lock(
				path,
				async () => {
					const directory = await this.#files.allocate(
						this.#files.resolve(name, BROWSER_RUN_DIRECTORY),
						generateBrowserRunId,
						options,
					)
					const slot = Object.freeze({ id: directory.id, directory: directory.path })
					this.#directories.add(directory.path)
					this.#slots.set(slot, directory.path)
					return slot
				},
				options,
			)
		} finally {
			allocation.resolve()
			if (FileBrowserRunStore.#allocations.get(path) === allocation.promise)
				FileBrowserRunStore.#allocations.delete(path)
		}
	}

	/** Returns the run stored under the journey name and id, or `undefined` when none is stored. */
	async get(
		name: string,
		id: string,
		options?: BrowserStoreOptions,
	): Promise<BrowserRun | undefined> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(name)
		validateBrowserRunId(id)
		const path = this.#files.resolve(name, BROWSER_RUN_DIRECTORY, id, BROWSER_RUN_FILE)
		const source = await this.#files.read(path, options)
		if (source === undefined) return undefined
		try {
			const value = parseJSON(source)
			if (!isRecord(value) || !('format' in value))
				throw new BrowserError('STORE_FILE', 'Missing run format')
			if (
				value['format'] === BROWSER_JOURNEY_FORMAT_VERSION &&
				(!isRecord(value['journey']) || !('format' in value['journey']))
			)
				throw new BrowserError('STORE_FILE', 'Missing run journey format')
			validateBrowserRun(value)
			if (value.id !== id || value.journey.name !== name)
				throw new BrowserError('STORE_FILE', 'Run identity differs from its directory')
			return value
		} catch (error) {
			throw translateBrowserStoreError(path, error)
		}
	}

	/** Writes the run under the journey name and the run id it carries. */
	async set(run: BrowserRun, options?: BrowserStoreOptions): Promise<void> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(run.journey.name)
		validateBrowserRunId(run.id)
		validateBrowserRun(run)
		const source = JSON.stringify(run)
		const directory = this.#files.resolve(run.journey.name, BROWSER_RUN_DIRECTORY, run.id)
		await this.#requireDirectory(directory, options)
		await this.#files.write(this.#files.resolve(directory, BROWSER_RUN_FILE), source, options)
	}

	/** Writes capture bytes under the name into the run directory `create` created for the slot. */
	async capture(
		slot: BrowserRunSlot,
		name: string,
		bytes: Uint8Array,
		options?: BrowserStoreOptions,
	): Promise<string> {
		options?.signal?.throwIfAborted()
		const directory = this.#slots.get(slot)
		if (directory === undefined || !/^s[1-9]\d*\.png$/.test(name))
			throw new BrowserError('STORE_PATH', 'Capture requires an opened slot and an sN.png name')
		const owned = new Uint8Array(bytes)
		await this.#requireDirectory(directory, options)
		await this.#files.write(this.#files.resolve(directory, name), owned, options)
		return name
	}

	/** Removes the run stored under the journey name and id; a missing run is a no-op. */
	async delete(name: string, id: string, options?: BrowserStoreOptions): Promise<void> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(name)
		validateBrowserRunId(id)
		const directory = this.#files.resolve(name, BROWSER_RUN_DIRECTORY, id)
		await this.#files.check(this.#files.resolve(directory, BROWSER_RUN_FILE), options)
		try {
			options?.signal?.throwIfAborted()
			await rm(directory, { recursive: true, force: true, maxRetries: 3 })
			this.#directories.delete(directory)
			options?.signal?.throwIfAborted()
		} catch (error) {
			options?.signal?.throwIfAborted()
			throw translateBrowserStoreError(directory, error)
		}
	}

	/** Removes every run and created slot of a journey and returns their count. */
	async clear(name: string, options?: BrowserStoreOptions): Promise<number> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(name)
		const parent = this.#files.resolve(name, BROWSER_RUN_DIRECTORY)
		if (!(await this.#files.check(parent, options))) return 0
		return this.#files.lock(
			this.#files.resolve(name, BROWSER_JOURNEY_LOCK_DIRECTORY),
			async () => {
				try {
					options?.signal?.throwIfAborted()
					const ids = await readdir(parent)
					// Check the whole removal before deleting any run, including unsaved slots.
					for (const id of ids) {
						validateBrowserRunId(id)
						await this.#files.check(this.#files.resolve(parent, id, BROWSER_RUN_FILE), options)
					}
					for (const id of ids) await this.delete(name, id, options)
					return ids.length
				} catch (error) {
					options?.signal?.throwIfAborted()
					throw translateBrowserStoreError(parent, error)
				}
			},
			options,
		)
	}

	/** Returns one page of the journey's runs, with the entries it could not read in `faults`. */
	async list(
		name: string,
		options?: BrowserStorePageOptions,
	): Promise<BrowserStorePage<BrowserRun>> {
		options?.signal?.throwIfAborted()
		validateBrowserJourneyName(name)
		return this.#files.list(
			this.#files.resolve(name, BROWSER_RUN_DIRECTORY),
			(id) => this.get(name, id, options),
			options,
		)
	}

	async #requireDirectory(directory: string, options?: BrowserStoreOptions): Promise<void> {
		if (!this.#directories.has(directory) || !(await this.#files.check(directory, options)))
			throw new BrowserError(
				'STORE_PATH',
				`Run directory was not opened or is missing: ${directory}`,
			)
		try {
			options?.signal?.throwIfAborted()
			const status = await lstat(directory)
			options?.signal?.throwIfAborted()
			if (!status.isDirectory())
				throw new BrowserError('STORE_PATH', `Run directory is not a directory: ${directory}`)
		} catch (error) {
			options?.signal?.throwIfAborted()
			throw translateBrowserStoreError(directory, error)
		}
	}
}
