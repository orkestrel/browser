import type { ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'
import type { BrowserViewport, CDPTarget } from '@src/core'
import type { OptionFault, Result } from '@orkestrel/contract'
import type {
	BrowserEngine,
	BrowserProfileRecord,
	BrowserProfileResult,
	SystemBrowser,
	SystemBrowserOptions,
} from './types.js'
import { existsSync, globSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, win32 as pathWin32, posix as pathPosix } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import {
	isArray,
	isCodedError,
	isError,
	isNumber,
	isRecord,
	isSafeInteger,
	isString,
	parseInteger,
	parseJSON,
	isJSONValue,
} from '@orkestrel/contract'
import { BrowserError, isBrowserError } from '@src/core'
import {
	BROWSER_CDP_PROTOCOL,
	BROWSER_CDP_LIST_PATH,
	BROWSER_ENV_PATH_KEYS,
	BROWSER_EXECUTABLE_PATHS,
	BROWSER_EXECUTABLE_NAMES,
	BROWSER_WINDOWS_SUFFIXES,
	BROWSER_WINDOWS_ROOT_FALLBACKS,
	BROWSER_STORE_ENV_KEY,
	BROWSER_STORE_DEFAULT_DIRS,
	BROWSER_STORE_CACHE_DIRS,
	BROWSER_STORE_LINK_NAME,
	BROWSER_STORE_GLOBS,
	BROWSER_ENGINE_HINTS,
	BROWSER_LAUNCH_ARGS,
	BROWSER_HEADLESS_ARG,
	BROWSER_DEFAULT_HOST,
	BROWSER_PROFILE_PREFIX,
	BROWSER_SERVER_CRASH,
	BROWSER_SERVER_UNRESOLVED,
	BROWSER_SERVER_UNAVAILABLE,
} from './constants.js'
import { BrowserEndpoint } from './BrowserEndpoint.js'

/**
 * Parses positive integer viewport dimensions in WIDTHxHEIGHT form.
 * @param value - The viewport environment variable, or undefined when unset
 * @returns The viewport, or undefined when absent or malformed
 * @example
 * parseBrowserViewport('1280x720') // { width: 1280, height: 720 }
 */
export function parseBrowserViewport(value: string | undefined): BrowserViewport | undefined {
	if (value === undefined) return undefined
	const match = /^([0-9]+)x([0-9]+)$/u.exec(value)
	if (match === null || match[0] !== value) return undefined
	const width = parseInteger(match[1])
	const height = parseInteger(match[2])
	if (
		width === undefined ||
		height === undefined ||
		!isSafeInteger(width) ||
		!isSafeInteger(height) ||
		width <= 0 ||
		height <= 0
	)
		return undefined
	return { width, height }
}

/**
 * Parses a profile record naming a positive process identifier and a loopback DevTools endpoint.
 * @param text - JSON record read from a browse profile
 * @returns The record, or undefined when its shape or endpoint is refused
 * @example
 * parseBrowserProfileRecord('{"pid":123,"endpoint":"ws://127.0.0.1:9222/devtools/browser/session"}')
 */
export function parseBrowserProfileRecord(text: string): BrowserProfileRecord | undefined {
	const record = parseJSON(text)
	if (!isRecord(record)) return undefined
	const pid = record['pid']
	const endpoint = record['endpoint']
	if (!isNumber(pid) || !isSafeInteger(pid) || pid <= 0 || !isString(endpoint)) return undefined
	const match = /^ws:\/\/127\.0\.0\.1:([1-9]\d*)\/devtools\/browser\/[^/?#\s\\]+$/.exec(endpoint)
	if (match === null || Number(match[1]) > 65535) return undefined
	return { pid, endpoint }
}

/**
 * Describes a browser loss with its code, cause, and the session state it invalidates.
 * @param code - Browser server diagnostic code
 * @param cause - The loss or refusal, including its process context when present
 * @param url - The lost page's last URL, when known
 * @returns The coded diagnostic and any operation-lifecycle guidance
 * @example
 * describeBrowserServerLoss('SERVER_UNAVAILABLE', new Error('Browser exited'))
 */
export function describeBrowserServerLoss(code: string, cause: unknown, url?: string): string {
	const pid = isBrowserError(cause) ? cause.context?.['pid'] : undefined
	const detail =
		cause === undefined ? 'Browser session lost' : isError(cause) ? cause.message : String(cause)
	const message = `${code}: ${detail.replace(/\.+$/u, '')}${isNumber(pid) ? ` (pid ${pid})` : ''}.`
	if (code !== BROWSER_SERVER_CRASH && code !== BROWSER_SERVER_UNRESOLVED) return message
	const lost = `Lost the page${url === undefined ? '' : ` at ${url}`}, its tabs, every element reference, the last projection, dialogs, holds, an unsaved recording, the active replay, and the isolated context's cookies.`
	const next = `The next call acquires a browser that starts at about:blank, or answers ${BROWSER_SERVER_UNAVAILABLE} when none can serve.`
	return code === BROWSER_SERVER_UNRESOLVED
		? `${message} The outcome is unknown. ${lost} Browse did not repeat the call. ${next}`
		: `${message} ${lost}`
}

/**
 * Formats a process identifier and UUID token as a lock entry name.
 * @param pid - Positive safe integer identifying the holder process
 * @param token - Lowercase UUID token identifying this acquisition
 * @returns The entry name
 * @example
 * formatBrowserLockEntry(123, '11111111-1111-4111-8111-111111111111')
 */
export function formatBrowserLockEntry(pid: number, token: string): string {
	return `${pid}-${token}`
}

/**
 * Parses the holder process identifier from a lock entry name.
 * @remarks Requires a positive safe integer followed by a lowercase UUID token.
 * @param name - Directory entry name
 * @returns The process identifier, or undefined when the entry is malformed
 * @example
 * parseBrowserLockEntry('123-11111111-1111-4111-8111-111111111111') // 123
 */
export function parseBrowserLockEntry(name: string): number | undefined {
	const match = /^([1-9]\d*)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.exec(
		name,
	)
	const pid = Number(match?.[1])
	return isSafeInteger(pid) && pid > 0 ? pid : undefined
}

// === Discovery helpers

/**
 * Enumerates every Chrome/Chromium/Edge executable discoverable on this
 * machine, deduplicated by normalized absolute path.
 *
 * @remarks
 * Resolution precedence (candidates appended in this order):
 * 1. `PLAYWRIGHT_EXECUTABLE_PATH`, then `CHROME_PATH` — explicit environment
 *    overrides that exist on disk
 * 2. Well-known platform install locations (Chrome, Edge, Chromium); Windows
 *    roots are derived from `PROGRAMFILES` / `PROGRAMFILES(X86)` / `LOCALAPPDATA`
 * 3. PATH probe for known command names (`which` on POSIX, `where` on Windows)
 * 4. Playwright-managed browser stores (`PLAYWRIGHT_BROWSERS_PATH`, `/opt/pw-browsers`,
 *    and the per-OS Playwright cache directory) — the top-level `chromium`
 *    link/binary, then the highest-revision `chromium-*` install found
 *
 * Each candidate is classified into a {@link BrowserEngine} through
 * `parseBrowserEngine` (unclassifiable candidates default to `'chromium'`),
 * and `options.engine` (when given) narrows the result to that engine.
 *
 * @param options - Overrides for the candidate sources; see {@link SystemBrowserOptions}
 * @returns Every discovered browser, in resolution-precedence order
 */
export function findSystemBrowsers(options?: SystemBrowserOptions): readonly SystemBrowser[] {
	const platform = process.platform
	const env = options?.env ?? process.env

	const candidates: string[] = []

	candidates.push(...findEnvOverrides(env))

	const paths = options?.paths ?? buildInstallPaths(platform, env)
	candidates.push(...findInstallPaths(paths))

	const names = options?.names ?? BROWSER_EXECUTABLE_NAMES
	candidates.push(...probePathNames(names, platform))

	const stores = options?.stores ?? buildStoreBases(env, platform)
	for (const store of stores) {
		candidates.push(...findStorePaths(store, platform))
	}

	const seen = new Set<string>()
	const browsers: SystemBrowser[] = []

	for (const executable of candidates) {
		const key = normalizeExecutablePath(executable, platform)
		if (seen.has(key)) continue
		seen.add(key)

		const engine = parseBrowserEngine(executable) ?? 'chromium'
		if (options?.engine !== undefined && engine !== options.engine) continue

		browsers.push({ executable, engine })
	}

	return browsers
}

/**
 * Classifies an executable path/name into a {@link BrowserEngine} by
 * case-insensitive hint, checked in the order edge → chromium → chrome.
 *
 * @param executable - Executable path or command name to classify
 * @returns The classified engine, or undefined when no hint matches
 */
export function parseBrowserEngine(executable: string): BrowserEngine | undefined {
	const lower = executable.toLowerCase()
	const order: readonly BrowserEngine[] = ['edge', 'chromium', 'chrome']
	for (const engine of order) {
		const hints = BROWSER_ENGINE_HINTS[engine]
		if (hints.some((hint) => lower.includes(hint))) return engine
	}
	return undefined
}

/** Normalizes an executable path for cross-source deduplication (case-insensitive on Windows). */
export function normalizeExecutablePath(path: string, platform: string): string {
	const normalized = platform === 'win32' ? pathWin32.normalize(path) : pathPosix.normalize(path)
	return platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Classifies a `/json/version` `Browser` string into a {@link BrowserEngine} (`Edg/` → edge, `Chrome/` → chrome, else chromium). */
export function browserToEngine(browser?: string): BrowserEngine {
	if (browser?.includes('Edg/') === true) return 'edge'
	if (browser?.includes('Chrome/') === true) return 'chrome'
	return 'chromium'
}

/**
 * Resolves a persistent caller profile or creates an isolated temporary one.
 *
 * @param path - Optional caller-owned persistent user-data directory
 * @returns The resolved profile and whether the library owns its lifecycle
 */
export async function createBrowserProfile(path?: string): Promise<BrowserProfileResult> {
	if (path !== undefined) return { path, temporary: false }
	const directory = await mkdtemp(join(tmpdir(), BROWSER_PROFILE_PREFIX))
	return { path: directory, temporary: true }
}

/**
 * Removes a library-owned isolated browser profile.
 *
 * @remarks
 * The path must remain a direct child of the operating-system temp directory
 * with {@link BROWSER_PROFILE_PREFIX}; this defensive check prevents a
 * malformed profile value from widening recursive deletion.
 *
 * @param profile - Resolved profile lifecycle result
 */
export async function removeBrowserProfile(profile: BrowserProfileResult): Promise<void> {
	if (!profile.temporary) return
	const path = resolve(profile.path)
	const temporary = resolve(tmpdir())
	if (dirname(path) !== temporary || !basename(path).startsWith(BROWSER_PROFILE_PREFIX)) {
		throw new BrowserError('ARGUMENT', 'Refusing to remove an unsafe browser profile path', {
			path,
		})
	}
	await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}

/** Checks the env-override keys (`PLAYWRIGHT_EXECUTABLE_PATH`, `CHROME_PATH`) in order and returns every one that exists. */
export function findEnvOverrides(
	env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
	const found: string[] = []
	for (const key of BROWSER_ENV_PATH_KEYS) {
		const value = env[key]
		if (value !== undefined && value.length > 0 && existsSync(value)) found.push(value)
	}
	return found
}

/** Builds the default well-known install-path candidates for a platform, deriving Windows roots from env vars. */
export function buildInstallPaths(
	platform: string,
	env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
	if (platform !== 'win32') return BROWSER_EXECUTABLE_PATHS[platform] ?? []

	const roots = buildWindowsRoots(env)
	const paths: string[] = []
	for (const root of roots) {
		for (const suffix of BROWSER_WINDOWS_SUFFIXES) {
			paths.push(pathWin32.join(root, suffix))
		}
	}
	return paths
}

/** Derives Windows install roots from env vars, falling back to well-known literals when absent. */
export function buildWindowsRoots(
	env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
	const programFiles = env['PROGRAMFILES'] ?? BROWSER_WINDOWS_ROOT_FALLBACKS['PROGRAMFILES']
	const programFilesX86 =
		env['PROGRAMFILES(X86)'] ?? BROWSER_WINDOWS_ROOT_FALLBACKS['PROGRAMFILES(X86)']
	const localAppData = env['LOCALAPPDATA']

	const roots = [programFiles, programFilesX86, localAppData]
	return roots.filter((root): root is string => root !== undefined)
}

/** Returns every candidate path that exists on disk, in the given order. */
export function findInstallPaths(paths: readonly string[]): readonly string[] {
	return paths.filter((path) => existsSync(path))
}

/** Probes PATH (`which`/`where`) for every resolvable command name, in the given order. */
export function probePathNames(names: readonly string[], platform: string): readonly string[] {
	const finder = platform === 'win32' ? 'where' : 'which'
	const found: string[] = []
	for (const name of names) {
		const result = spawnSync(finder, [name], { stdio: 'pipe' })
		if (result.status === 0) {
			const executable = readFirstLine(result.stdout.toString('utf-8'))
			if (executable !== undefined) found.push(executable)
		}
	}
	return found
}

/**
 * Returns the first non-empty line of a command's output, without its
 * surrounding whitespace.
 *
 * @remarks
 * `where` reports every PATH match on its own CRLF-terminated line, so a
 * carriage return left on the first line would travel into `existsSync` and
 * `spawn` as part of the executable path.
 *
 * @param output - Raw decoded standard output of a command
 * @returns The first line carrying text, or undefined when the output has none
 *
 * @example
 * ```ts
 * readFirstLine('C:\\bin\\chrome.exe\r\nC:\\other\\chrome.exe\r\n') // 'C:\\bin\\chrome.exe'
 * ```
 */
export function readFirstLine(output: string): string | undefined {
	for (const line of output.split(/\r?\n/)) {
		const text = line.trim()
		if (text.length > 0) return text
	}
	return undefined
}

/** Builds the default Playwright browser store base directories to search for a managed Chromium. */
export function buildStoreBases(
	env: Readonly<Record<string, string | undefined>>,
	platform: string,
): readonly string[] {
	const bases: string[] = []

	const envBase = env[BROWSER_STORE_ENV_KEY]
	if (envBase !== undefined && envBase.length > 0) bases.push(envBase)

	bases.push(...BROWSER_STORE_DEFAULT_DIRS)

	if (platform === 'win32') {
		const localAppData = env['LOCALAPPDATA']
		if (localAppData !== undefined) bases.push(pathWin32.join(localAppData, 'ms-playwright'))
	} else {
		const cacheDir = BROWSER_STORE_CACHE_DIRS[platform]
		const home = env['HOME']
		if (cacheDir !== undefined && home !== undefined) bases.push(pathPosix.join(home, cacheDir))
	}

	return bases
}

/** Searches one store base for the top-level `chromium` link and every `chromium-*` install, highest revision first. */
export function findStorePaths(base: string, platform: string): readonly string[] {
	const joiner = platform === 'win32' ? pathWin32.join : pathPosix.join
	const found: string[] = []

	const linkPath = joiner(base, BROWSER_STORE_LINK_NAME)
	if (existsSync(linkPath)) found.push(linkPath)

	const glob = BROWSER_STORE_GLOBS[platform]
	if (glob === undefined) return found

	const pattern = `${base.replaceAll('\\', '/')}/${glob}`
	const matches = globSync(pattern).filter((match) => existsSync(match))
	matches.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
	found.push(...matches)

	return found
}

/**
 * Launches a browser process with raw-CDP debugging flags.
 *
 * @remarks
 * Merges every caller and library `--disable-features` value into one switch because Chromium
 * reads only the last occurrence. Keeps `msImplicitSignin` disabled alongside caller features;
 * Chrome and Chromium ignore this Edge feature name. Preserves the caller's other arguments.
 *
 * POSIX launches own an isolated process group so lifecycle teardown can
 * signal and await every Chromium subprocess without affecting the caller.
 * Windows launches are not detached and own no group, so teardown there
 * signals one process by identifier: the spawned process, or the process the
 * launcher handed the endpoint to when that spawned process re-executed the
 * browser and exited. Terminating a Chromium browser process takes its own
 * subprocesses with it, so that single signal drains the tree.
 *
 * @param executable - Absolute path to the browser executable
 * @param port - Port the browser exposes its CDP endpoint on, or undefined for a port the operating system picks
 * @param headless - Whether to launch in headless mode
 * @param profile - Optional user-data-dir for a persistent profile
 * @param extra - Additional command-line flags
 * @returns The spawned ChildProcess, whose standard error carries the endpoint line `readBrowserEndpoint` reads
 */
export function launchBrowserProcess(
	executable: string,
	port: number | undefined,
	headless: boolean,
	profile?: string,
	extra?: readonly string[],
): ChildProcess {
	// Caller-supplied args come first so a script path (for example `node <script>`,
	// used to spawn a Node stand-in executable cross-platform in tests) lands
	// as an early positional argv entry ahead of the CDP flags that follow —
	// Chromium itself accepts flags in any order, so production is unaffected.
	const args: string[] = []
	const features = new Set<string>()
	for (const arg of [
		...(extra ?? []),
		`--remote-debugging-port=${port ?? 0}`,
		...BROWSER_LAUNCH_ARGS,
	]) {
		if (arg === '--disable-features') continue
		if (arg.startsWith('--disable-features=')) {
			for (const feature of arg.slice('--disable-features='.length).split(',')) {
				if (feature.trim() !== '') features.add(feature.trim())
			}
		} else args.push(arg)
	}
	args.push(`--disable-features=${[...features].join(',')}`)

	if (headless) args.push(BROWSER_HEADLESS_ARG)
	if (profile !== undefined) args.push(`--user-data-dir=${profile}`)

	return spawn(executable, args, {
		stdio: ['ignore', 'ignore', 'pipe'],
		detached: process.platform !== 'win32',
	})
}

/**
 * Reads the CDP endpoint a launched browser announces on its standard error.
 *
 * @remarks
 * Chromium prints `DevTools listening on ws://HOST:PORT/devtools/browser/ID` after it binds the
 * debugging port. The read splits arriving text on line breaks across chunks, so a line split
 * between two chunks and a line ending `\r\n` both resolve. After resolving, the stream keeps
 * draining until it closes so the browser's logging never fills the pipe.
 *
 * @param stream - The browser's standard error
 * @param signal - Abort that rejects the read with its reason
 * @returns The `ws://` endpoint the browser announced
 *
 * @throws When the stream closes without the line, or the signal aborts first
 */
export function readBrowserEndpoint(stream: Readable, signal: AbortSignal): Promise<string> {
	return new BrowserEndpoint(stream, { signal }).endpoint
}

/**
 * Translates a filesystem or validation failure into a coded `BrowserError` naming its path.
 *
 * @remarks
 * `EACCES` and `EPERM` become `STORE_ACCESS`. A `BrowserError` keeps its own code unless that code
 * is `JOURNEY_INVALID`, and every other cause becomes `STORE_FILE`. The message prefixes the cause's
 * message with the path, and the context carries the path.
 *
 * @param path - The path the failed operation named
 * @param error - The cause the operation threw
 * @returns The coded error to throw in the cause's place
 *
 * @example
 * ```ts
 * import { translateBrowserStoreError } from '@orkestrel/browser/server'
 *
 * const cause = Object.assign(new Error('denied'), { code: 'EACCES' })
 * translateBrowserStoreError('/store/a.json', cause).code // 'STORE_ACCESS'
 * ```
 */
export function translateBrowserStoreError(path: string, error: unknown): BrowserError {
	const code = isCodedError(error) ? error.code : undefined
	return new BrowserError(
		code === 'EACCES' || code === 'EPERM'
			? 'STORE_ACCESS'
			: error instanceof BrowserError && code !== 'JOURNEY_INVALID'
				? error.code
				: 'STORE_FILE',
		`${path}: ${error instanceof Error ? error.message : String(error)}`,
		{ path },
	)
}

/**
 * Maps a refused file-store option to a coded `ARGUMENT` error.
 *
 * @param fault - The option fault `resolveOptionFields` reports
 * @returns The `ARGUMENT` error naming the `limit` or `root` option that failed
 *
 * @example
 * ```ts
 * import { refuseBrowserStoreOption } from '@orkestrel/browser/server'
 *
 * refuseBrowserStoreOption({ reason: 'invalid', path: ['limit'], key: 'limit' }).code // 'ARGUMENT'
 * ```
 */
export function refuseBrowserStoreOption(fault: OptionFault): BrowserError {
	return new BrowserError(
		'ARGUMENT',
		fault.key === 'root'
			? 'The store root must be a directory path'
			: 'The listing cap must be a positive integer',
		{ subject: 'store' },
	)
}

/**
 * Checks the cross-field rules of resolved file-store options.
 *
 * @param options - The resolved options, carrying the listing cap
 * @throws Thrown when `limit` is below `1`, with `ARGUMENT`
 *
 * @example
 * ```ts
 * import { validateBrowserStoreOptions } from '@orkestrel/browser/server'
 *
 * validateBrowserStoreOptions({ limit: 100 }) // returns
 * validateBrowserStoreOptions({ limit: 0 }) // throws ARGUMENT
 * ```
 */
export function validateBrowserStoreOptions(options: { readonly limit: number }): void {
	if (options.limit < 1)
		throw new BrowserError('ARGUMENT', 'The listing cap must be a positive integer', {
			subject: 'store',
		})
}

/**
 * Fetches the current CDP target list from a browser's `/json/list` endpoint, as a `Result`
 * carrying either the targets or a coded `BrowserError`.
 *
 * @remarks
 * The endpoint is a network boundary, so an unreachable host, a non-2xx
 * response, and a body that is not a JSON array each come back as a failed
 * `Result` carrying a coded `BrowserError`. An entry missing a
 * required string field is skipped rather than failing the whole list.
 *
 * @param port - Port the browser exposes its CDP endpoint on
 * @param timeout - Request timeout in milliseconds
 * @param host - Host the browser exposes its CDP endpoint on (default `127.0.0.1`)
 * @returns The normalized CDP targets, or the fault that stopped the request
 *
 * @example
 * ```ts
 * import { fetchCDPTargets } from '@orkestrel/browser/server'
 *
 * const result = await fetchCDPTargets(9222, 2000)
 * if (result.success) log(result.value.length)
 * else log(result.error.code)
 * ```
 */
export async function fetchCDPTargets(
	port: number,
	timeout: number,
	host: string = BROWSER_DEFAULT_HOST,
): Promise<Result<readonly CDPTarget[], BrowserError>> {
	const url = `${BROWSER_CDP_PROTOCOL}://${host}:${port}${BROWSER_CDP_LIST_PATH}`
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), timeout)

	try {
		const response = await fetch(url, { signal: controller.signal })

		if (!response.ok) {
			return {
				success: false,
				error: new BrowserError('CONNECTION', 'CDP target list request was refused', {
					url,
					status: response.status,
				}),
			}
		}

		const list: unknown = await response.json()
		if (!isArray(list)) {
			return {
				success: false,
				error: new BrowserError('CONNECTION', 'CDP target list is not a JSON array', { url }),
			}
		}

		const targets: CDPTarget[] = []
		for (const entry of list) {
			if (!isRecord(entry)) continue
			if (
				!isString(entry['id']) ||
				!isString(entry['type']) ||
				!isString(entry['title']) ||
				!isString(entry['url'])
			) {
				continue
			}

			targets.push({
				id: entry['id'],
				category: entry['type'],
				title: entry['title'],
				url: entry['url'],
			})
		}

		return { success: true, value: targets }
	} catch (error) {
		return {
			success: false,
			error: new BrowserError('CONNECTION', 'CDP target list is unreachable', {
				url,
				error: isJSONValue(error) ? error : String(error),
			}),
		}
	} finally {
		clearTimeout(timer)
	}
}
