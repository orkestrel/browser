import type {
	BrowserStoreFault,
	BrowserStoreOptions,
	BrowserStorePage,
	BrowserStorePageOptions,
} from '@src/core'
import type { FileBrowserStoreInterface, FileBrowserStoreOptions } from '../types.js'
import type { FileHandle } from 'node:fs/promises'
import {
	defaultOption,
	isCodedError,
	isSafeInteger,
	isString,
	requiredOption,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { inspectProcess } from '@orkestrel/process/server'
import { realpathSync } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { BrowserError, validateBrowserRunId, validateBrowserStorePage } from '@src/core'
import { BROWSER_FILE_STORE_LIMIT, BROWSER_JOURNEY_LOCK_ATTEMPTS } from '../constants.js'
import {
	formatBrowserLockEntry,
	parseBrowserLockEntry,
	refuseBrowserStoreOption,
	translateBrowserStoreError,
	validateBrowserStoreOptions,
} from '../helpers.js'

/**
 * Shares confined filesystem operations between the journey and run stores.
 *
 * @remarks
 * Requires an existing root directory. Links present during a component check are refused;
 * replacement between a check and its use by another filesystem writer is outside this boundary.
 * An option the store refuses rejects with `ARGUMENT`, and a missing root with `STORE_PATH`.
 *
 * @example
 * ```ts
 * import { mkdtemp, rm } from 'node:fs/promises'
 * import { tmpdir } from 'node:os'
 * import { join } from 'node:path'
 * import { FileBrowserStore } from '@orkestrel/browser/server'
 *
 * const root = await mkdtemp(join(tmpdir(), 'store-'))
 * const files = new FileBrowserStore({ root })
 * const directory = files.resolve('check-ready')
 * await files.create(directory)
 * await files.write(files.resolve('check-ready', 'journey.json'), '{}')
 * await files.read(files.resolve('check-ready', 'journey.json')) // '{}'
 * await rm(root, { recursive: true })
 * ```
 */
export class FileBrowserStore implements FileBrowserStoreInterface {
	static readonly #locks: Map<string, Promise<void>> = new Map()
	readonly #root: string
	readonly #limit: number

	constructor(options: FileBrowserStoreOptions) {
		const resolved = resolveOptions(
			options,
			{
				root: requiredOption(isString),
				limit: defaultOption(isSafeInteger, BROWSER_FILE_STORE_LIMIT),
			},
			{
				door: 'FileBrowserStore',
				refuse: refuseBrowserStoreOption,
				check: validateBrowserStoreOptions,
			},
		)
		this.#limit = resolved.limit
		try {
			this.#root = realpathSync(resolved.root)
		} catch (error) {
			if (isCodedError(error) && error.code === 'ENOENT')
				throw new BrowserError('STORE_PATH', `Missing root: ${resolved.root}`, {
					path: resolved.root,
				})
			throw translateBrowserStoreError(resolved.root, error)
		}
	}

	resolve(...parts: readonly string[]): string {
		const path = resolve(this.#root, ...parts)
		if (
			path !== this.#root &&
			!path.startsWith(this.#root.endsWith(sep) ? this.#root : this.#root + sep)
		)
			throw new BrowserError('STORE_PATH', `Refused path: ${path}`)
		return path
	}

	async check(path: string, options?: BrowserStoreOptions): Promise<boolean> {
		this.resolve(path)
		const parts = relative(this.#root, path).split(sep).filter(Boolean)
		const checked = await [undefined, ...parts].reduce(
			async (previous, part, index) => {
				const ancestor = await previous
				if (!ancestor.exists) return ancestor
				const current = part === undefined ? ancestor.path : this.resolve(ancestor.path, part)
				options?.signal?.throwIfAborted()
				try {
					const status = await lstat(current)
					options?.signal?.throwIfAborted()
					if (status.isSymbolicLink())
						throw new BrowserError('STORE_PATH', `Refused symbolic link: ${current}`)
					if (index < parts.length && !status.isDirectory())
						throw new BrowserError('STORE_PATH', `Not a directory: ${current}`)
				} catch (error) {
					options?.signal?.throwIfAborted()
					if (isCodedError(error) && error.code === 'ENOENT')
						return { path: current, exists: false }
					throw translateBrowserStoreError(current, error)
				}
				return { path: current, exists: true }
			},
			Promise.resolve({ path: this.#root, exists: true }),
		)
		return checked.exists
	}

	async create(path: string, options?: BrowserStoreOptions): Promise<void> {
		if (await this.check(path, options)) return
		if (path === this.#root) throw new BrowserError('STORE_PATH', `Missing root: ${path}`)
		await this.create(dirname(path), options)
		options?.signal?.throwIfAborted()
		const made = await settle(() => mkdir(path))
		if (!made.success && !(isCodedError(made.error) && made.error.code === 'EEXIST'))
			throw translateBrowserStoreError(path, made.error)
		await this.check(path, options)
	}

	async read(path: string, options?: BrowserStoreOptions): Promise<string | undefined> {
		if (!(await this.check(path, options))) return undefined
		options?.signal?.throwIfAborted()
		const read = await settle(() => readFile(path, { encoding: 'utf8', signal: options?.signal }))
		options?.signal?.throwIfAborted()
		if (read.success) return read.value
		if (isCodedError(read.error) && read.error.code === 'ENOENT') return undefined
		throw translateBrowserStoreError(path, read.error)
	}

	async write(
		path: string,
		value: string | Uint8Array,
		options?: BrowserStoreOptions,
	): Promise<void> {
		const temporary = this.resolve(dirname(path), `.${randomUUID()}.tmp`)
		const file = await this.#openTemporary(path, temporary, options)
		try {
			await this.#commitTemporary(file, path, temporary, value, options)
		} catch (error) {
			try {
				options?.signal?.throwIfAborted()
				throw translateBrowserStoreError(path, error)
			} finally {
				await this.remove(temporary)
			}
		}
	}

	async remove(path: string, options?: BrowserStoreOptions): Promise<void> {
		if (!(await this.check(path, options))) return
		options?.signal?.throwIfAborted()
		const removed = await settle(() => unlink(path))
		if (removed.success) return
		options?.signal?.throwIfAborted()
		if (!(isCodedError(removed.error) && removed.error.code === 'ENOENT'))
			throw translateBrowserStoreError(path, removed.error)
	}

	async lock<T>(path: string, action: () => Promise<T>, options?: BrowserStoreOptions): Promise<T> {
		const key = this.resolve(path)
		const previous = FileBrowserStore.#locks.get(key)
		const released = Promise.withResolvers<void>()
		FileBrowserStore.#locks.set(key, released.promise)
		try {
			await previous
			options?.signal?.throwIfAborted()
			return await this.#lockFile(key, action, options)
		} finally {
			released.resolve()
			if (FileBrowserStore.#locks.get(key) === released.promise) FileBrowserStore.#locks.delete(key)
		}
	}

	async list<T>(
		path: string,
		reader: (name: string) => Promise<T | undefined>,
		options?: BrowserStorePageOptions,
	): Promise<BrowserStorePage<T>> {
		const offset = options?.offset ?? 0
		const requested = options?.limit ?? this.#limit
		validateBrowserStorePage(offset, requested)
		const limit = Math.min(requested, this.#limit)
		const entries: T[] = []
		const faults: BrowserStoreFault[] = []
		if (!(await this.check(path, options))) return { entries, faults, truncated: false }
		const names = await this.#readNames(path, options)
		for (const name of names) {
			options?.signal?.throwIfAborted()
			const read = await settle(() => reader(name))
			if (!read.success) {
				options?.signal?.throwIfAborted()
				const error = read.error
				const reason = error instanceof BrowserError ? error.context?.['reason'] : undefined
				faults.push({
					name,
					reason:
						typeof reason === 'string'
							? reason
							: error instanceof BrowserError && error.code === 'STORE_PATH'
								? 'The entry path is refused'
								: error instanceof BrowserError && error.code === 'STORE_ACCESS'
									? 'Permission denied'
									: error instanceof BrowserError && error.code === 'STORE_FORMAT'
										? 'Unknown file format'
										: 'The stored entry is malformed or unreadable',
				})
				continue
			}
			const entry = read.value
			if (entry === undefined) continue
			entries.push(entry)
			if (entries.length > offset + limit)
				return {
					entries: entries.filter((_entry, index) => index >= offset && index < offset + limit),
					faults,
					truncated: true,
				}
		}
		return { entries: entries.filter((_entry, index) => index >= offset), faults, truncated: false }
	}

	async allocate(
		parent: string,
		candidate: () => string,
		options?: BrowserStoreOptions,
	): Promise<{ readonly id: string; readonly path: string }> {
		await this.create(parent, options)
		for (;;) {
			options?.signal?.throwIfAborted()
			const id = candidate()
			validateBrowserRunId(id)
			const path = this.resolve(parent, id)
			await this.check(path, options)
			options?.signal?.throwIfAborted()
			const made = await settle(() => mkdir(path))
			options?.signal?.throwIfAborted()
			if (made.success) return { id, path }
			if (isCodedError(made.error) && made.error.code === 'EEXIST') continue
			throw translateBrowserStoreError(path, made.error)
		}
	}

	async #openTemporary(
		path: string,
		temporary: string,
		options?: BrowserStoreOptions,
	): Promise<FileHandle> {
		try {
			await this.check(path, options)
			await this.check(temporary, options)
			options?.signal?.throwIfAborted()
			return await open(temporary, 'wx')
		} catch (error) {
			options?.signal?.throwIfAborted()
			throw translateBrowserStoreError(path, error)
		}
	}

	async #commitTemporary(
		file: FileHandle,
		path: string,
		temporary: string,
		value: string | Uint8Array,
		options?: BrowserStoreOptions,
	): Promise<void> {
		try {
			options?.signal?.throwIfAborted()
			await file.writeFile(value, { signal: options?.signal })
		} finally {
			await file.close()
		}
		await this.check(path, options)
		await this.check(temporary, options)
		options?.signal?.throwIfAborted()
		try {
			await rename(temporary, path)
		} catch (error) {
			// A file cannot replace a directory: hosts report EISDIR or EPERM.
			const target = await lstat(path).catch(() => undefined)
			if (
				isCodedError(error) &&
				(error.code === 'EISDIR' || error.code === 'EPERM') &&
				target?.isDirectory()
			)
				throw new BrowserError('STORE_FILE', `Cannot replace directory: ${path}`, {
					path,
				})
			throw error
		}
	}

	async #lockFile<T>(
		path: string,
		action: () => Promise<T>,
		options?: BrowserStoreOptions,
	): Promise<T> {
		await this.create(dirname(path), options)
		const name = formatBrowserLockEntry(process.pid, randomUUID())
		const entry = this.resolve(path, name)
		for (const lock of Array.from({ length: BROWSER_JOURNEY_LOCK_ATTEMPTS }, () => path)) {
			await this.check(lock, options)
			options?.signal?.throwIfAborted()
			const made = await settle(() => mkdir(lock))
			if (!made.success) {
				if (!(isCodedError(made.error) && made.error.code === 'EEXIST'))
					throw translateBrowserStoreError(lock, made.error)
				const entries = await this.#readLock(lock, options)
				if (entries === undefined) continue
				if (entries.length > 1) break
				const holder = entries[0]
				if (holder !== undefined) {
					const pid = parseBrowserLockEntry(holder)
					if (pid === undefined || inspectProcess(pid) !== false) break
					if (!(await this.#unlinkLock(this.resolve(lock, holder)))) continue
				}
				await this.#removeLock(lock)
				continue
			}
			const cleanup: Array<() => Promise<boolean>> = []
			try {
				await this.check(entry, options)
				try {
					const file = await open(entry, 'wx')
					cleanup.push(this.#unlinkLock.bind(this, entry))
					await file.close()
				} catch (error) {
					if (isCodedError(error) && error.code === 'ENOENT') continue
					throw translateBrowserStoreError(entry, error)
				}
				// An empty directory can be replaced between mkdir and entry creation.
				const entries = await this.#readLock(lock, options)
				if (entries?.length !== 1 || entries[0] !== name) break
				options?.signal?.throwIfAborted()
				return await action()
			} finally {
				for (const release of cleanup) await release()
				await this.#removeLock(lock)
			}
		}
		throw new BrowserError('STORE_LOCKED', `Journey is locked: ${path}`)
	}

	async #readNames(path: string, options?: BrowserStoreOptions): Promise<readonly string[]> {
		try {
			options?.signal?.throwIfAborted()
			return (await readdir(path)).sort()
		} catch (error) {
			options?.signal?.throwIfAborted()
			throw translateBrowserStoreError(path, error)
		}
	}

	async #readLock(
		path: string,
		options?: BrowserStoreOptions,
	): Promise<readonly string[] | undefined> {
		await this.check(path, options)
		try {
			const entries = await readdir(path, { withFileTypes: true })
			for (const entry of entries) {
				await this.check(this.resolve(path, entry.name), options)
				if (!entry.isFile()) throw new BrowserError('STORE_LOCKED', `Journey is locked: ${path}`)
			}
			return entries.map((entry) => entry.name)
		} catch (error) {
			if (isCodedError(error)) {
				if (error.code === 'ENOENT') return undefined
				if (error.code === 'ENOTDIR')
					throw new BrowserError('STORE_LOCKED', `Journey is locked: ${path}`)
			}
			throw translateBrowserStoreError(path, error)
		}
	}

	async #unlinkLock(path: string): Promise<boolean> {
		await this.check(path)
		const removed = await settle(() => unlink(path))
		if (removed.success) return true
		if (
			isCodedError(removed.error) &&
			(removed.error.code === 'ENOENT' || removed.error.code === 'ENOTEMPTY')
		)
			return false
		throw new BrowserError('STORE_ACCESS', `Cannot remove lock entry: ${path}`, {
			path,
		})
	}

	async #removeLock(path: string): Promise<void> {
		await this.check(path)
		const removed = await settle(() => rmdir(path))
		if (removed.success) return
		if (isCodedError(removed.error)) {
			if (removed.error.code === 'ENOTEMPTY') return
			if (removed.error.code === 'ENOENT' || removed.error.code === 'EPERM') {
				const status = await settle(() => lstat(path))
				if (status.success) {
					if (status.value.isDirectory()) return
				} else if (isCodedError(status.error) && status.error.code === 'ENOENT') return
			}
		}
		throw new BrowserError('STORE_ACCESS', `Cannot remove lock directory: ${path}`, {
			path,
		})
	}
}
