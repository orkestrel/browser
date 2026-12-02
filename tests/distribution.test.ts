// The artifact a consumer installs, measured rather than described. This workspace
// is packed and installed into a throwaway consumer, and every following claim is read
// off that installed tree: the exports map it publishes, the declarations it ships,
// and the module objects a real runtime hands a consumer. Outside the generated
// journey module, nothing here names this package, one of its exports, or how many
// there are, so the proof stays true as the published surface moves.
import type { PlaywrightProviderOptions } from '@vitest/browser-playwright'
import type { Browser } from 'playwright'
import type { SpawnSyncReturns } from 'node:child_process'
import type { TestContext } from 'vitest'
import type { MCPClientInterface } from '@orkestrel/mcp'
import { spawnSync } from 'node:child_process'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'
import { createMCPClient } from '@orkestrel/mcp'
import { createStdioClientTransport } from '@orkestrel/mcp/server'
import { createTeardown, requireValue } from '@orkestrel/test'
import { attempt } from '@orkestrel/contract'
import { resolveBrowser, resolvePinnedBrowser } from '../configs/browsers.js'
import { afterAll, describe, expect, it } from 'vitest'
import { BROWSER_TOOL_TIMEOUT_MS, compileBrowserJourney } from '@src/core'
import { BROWSER_JOURNEY_SNAPSHOT_FILE, createFileBrowserJourneyStore } from '@src/server'
import { BROWSER_JOURNEY_ACTION_FIXTURE, BROWSER_JOURNEY_FIXTURE } from './setup.js'
import {
	BROWSE_ENDINGS,
	BROWSE_VOCABULARY,
	BrowseChild,
	FIFO_PATHS,
	FIXTURE_LATE_TEXT,
	PROCESS_ARGUMENTS_LISTED,
	createFifo,
	createFixtureServer,
	destroyChromiumProcesses,
	endBrowseChild,
	openFifoWriter,
	readBundleImports,
	readChromiumProcesses,
	readProfiles,
	startBrowseChild,
} from './setupServer.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
// The compiler this workspace installs, run as a command rather than called in
// process: the command and its plain-text diagnostics are the same across the
// compiler majors this toolchain supports, and its in-process API is not. It is
// resolved from the workspace under proof, so a consumer of the packed artifact is
// checked by the same compiler that workspace's own `check` script runs.
const TSC = join(
	dirname(createRequire(join(ROOT, 'package.json')).resolve('typescript/package.json')),
	'bin/tsc',
)
// Windows needs a shell to launch a `.cmd`: Node refuses one directly because of the
// batch-argument hardening, and `spawnSync` returns `EINVAL` with a null status
// rather than an exit code a caller can read. Every following argument is a literal or
// a path this file built, so the shell has nothing to escape.
const SHELL = process.platform === 'win32'
// `prepublishOnly` runs this proof as `npm run test:distribution -- --mode release`,
// and the root configuration's project factories carry that mode into this project.
// Release is the publish gate, so evidence it cannot obtain fails there and skips
// everywhere else: a gate that passes on missing evidence proves nothing.
const RELEASE = import.meta.env.MODE === 'release'
// The built output directory convention a browser face may publish from. Every
// selection reads this prefix off the export target and never off the subpath name. A
// workspace whose only published face is the browser one publishes that face at the
// root subpath, so a rule keyed on the subpath name drives a browser bundle through
// Node and the miss is silent.
const BROWSER_OUTPUT = './dist/src/browser/'
const ABSENT_SUBPATH = '/no-subpath-is-published-under-this-name'
// A compiler diagnostic that says where it is: the path relative to the directory
// the compiler ran in, the 1-based line and column, the code, and the message. The
// diagnostics are the verdict rather than the exit code, which differs between the
// compiler majors this toolchain supports, so a reported line matching nothing here
// came from something other than a check of a consumer module.
const DIAGNOSTIC_PATTERN = /^(.+?)\(\d+,\d+\): error TS\d+: /u
const PING = ['ping', '--fetch-retries=0', '--fetch-timeout=5000', '--loglevel=silent']
const ESM_DRIVER = 'drive.mjs'
const CJS_DRIVER = 'drive.cjs'
const CONSUMER_MANIFEST = { name: 'distribution-consumer', private: true, type: 'module' }
const ESM_DRIVER_SOURCE = `const entry = await import(process.argv[2])
process.stdout.write(JSON.stringify(Object.keys(entry).sort()))
`
const CJS_DRIVER_SOURCE = `const entry = require(process.argv[2])
process.stdout.write(JSON.stringify(Object.keys(entry).sort()))
`

// The extensions a JavaScript handler loads as modules. Node loads a native addon
// through its addon handler instead, so that extension is named separately.
const MODULE_EXTENSIONS = ['.js', '.mjs', '.cjs']
const ADDON_EXTENSION = '.node'
// The extensions a declaration file carries. A `require` condition declares
// `.d.cts` and an ESM-only one `.d.mts`, so the `.d.ts` spelling alone does not
// name them.
const DECLARATION_EXTENSIONS = ['.d.ts', '.d.cts', '.d.mts']
type Format = 'module' | 'commonjs'

// The Node import target is resolved with the conditions that driver supplies. The
// CommonJS compile probe is selected from its declaration's format, and its runtime
// drive loads the same subpath through Node's require resolver. Vite's production
// client build enables its module and browser conditions.
const RUNTIME_CONDITIONS = Object.freeze({
	module: Object.freeze(['node-addons', 'node', 'import', 'module-sync']),
	commonjs: Object.freeze(['node-addons', 'node', 'require', 'module-sync']),
	browser: Object.freeze(['module', 'browser', 'production', 'import']),
})
// TypeScript's Node resolutions add `node` to the format condition. Its bundler
// resolution does not, so a browser drive compares against the declaration a bundler
// consumer reads rather than borrowing the Node declaration.
const BUNDLER_CONDITIONS = Object.freeze({
	module: ['types', 'import'],
	commonjs: ['types', 'require'],
})
const DECLARATION_CONDITIONS = Object.freeze({
	module: ['types', 'node', 'import'],
	commonjs: ['types', 'node', 'require'],
	browser: BUNDLER_CONDITIONS.module,
})

interface Resolution {
	readonly label: string
	readonly resolution: string
	readonly module: string
	readonly conditions: Readonly<Record<Format, readonly string[]>>
}

interface TargetResolution {
	readonly target: string
}

// Each compile driver carries the compiler options its scratch project sets and
// the conditions TypeScript applies for that resolution and importing format. A
// `require`-only subpath therefore stays in each CommonJS probe that can resolve it.
// The option values are the spellings the project file takes, so nothing here needs
// the compiler's own API to name them.
const RESOLUTIONS: readonly Resolution[] = [
	{
		label: 'node16',
		resolution: 'node16',
		module: 'node16',
		conditions: DECLARATION_CONDITIONS,
	},
	{
		label: 'nodenext',
		resolution: 'nodenext',
		module: 'nodenext',
		conditions: DECLARATION_CONDITIONS,
	},
	{
		label: 'bundler',
		resolution: 'bundler',
		module: 'esnext',
		conditions: BUNDLER_CONDITIONS,
	},
]

// The driver a bundled consumer reads declarations under. A browser application
// compiles through a bundler, so the browser drive answers under this one alone,
// and naming it here is what keeps that selection tied to the driver it selects.
const BROWSER_DRIVER = RESOLUTIONS.find((candidate) => candidate.label === 'bundler')
if (BROWSER_DRIVER === undefined) throw new Error("RESOLUTIONS carries no 'bundler' row")

const FORMATS: ReadonlyArray<readonly [extension: string, format: Format]> = [
	['ts', 'module'],
	['cts', 'commonjs'],
]

// One published subpath, resolved to what this proof can drive: the specifier a
// consumer writes, whether the declarations its consumer formats resolve at all,
// whether the exports map answers the browser condition with a target of its own,
// whether it answers `import` and `require` at all, and whether the target that
// `require` answers with is one that a CommonJS consumer loads.
interface Entry {
	readonly subpath: string
	readonly specifier: string
	readonly mapping: unknown
	readonly declaration: {
		readonly importable: boolean
		readonly requirable: boolean
		readonly browsable: boolean
	}
	readonly browsable: boolean
	readonly importable: boolean
	readonly requirable: boolean
	readonly loadable: boolean
}

// The installed tree every claim is read from. Every subpath the exports map names
// lands in exactly one of `entries`, `undeclared`, and `excluded`, so a subpath this
// proof cannot drive is reported rather than dropped.
interface Stage {
	readonly consumer: string
	readonly installed: string
	readonly archives: readonly string[]
	readonly entries: readonly Entry[]
	readonly subpaths: readonly string[]
	readonly undeclared: readonly string[]
	readonly excluded: readonly string[]
	readonly targets: readonly string[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNames(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((name) => typeof name === 'string')
}

// A fallback list, which is what Node reads an array in an exports entry as. The
// narrowing is what the following walkers need: `Array.isArray` widens an `unknown`
// member to `any`, and an entry read that way is not read at all.
function isList(value: unknown): value is readonly unknown[] {
	return Array.isArray(value)
}

// Whether a string is a valid package target. Node rejects a target outside the
// package and a target containing a dot, parent, or node_modules segment during
// package-target resolution. A later module-resolution failure is not the same
// thing: an array falls through the former and keeps the latter.
function isPackageTarget(target: string): boolean {
	if (!target.startsWith('./')) return false
	for (const segment of target.slice(2).split(/[\\/]/u)) {
		const result = attempt(() => decodeURIComponent(segment))
		const decoded = result.success ? result.value : segment
		const normalized = decoded.toLowerCase()
		if (normalized === '.' || normalized === '..' || normalized === 'node_modules') return false
	}
	return true
}

function readJson(path: string): unknown {
	const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
	return parsed
}

function readManifestName(path: string): string {
	const manifest = readJson(path)
	if (!isRecord(manifest) || typeof manifest.name !== 'string') {
		throw new Error(`The manifest at ${path} declares no package name`)
	}
	return manifest.name
}

function writeFile(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, content)
}

function readOutput(result: SpawnSyncReturns<string>): string {
	return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
}

function runNpm(args: readonly string[], cwd: string): SpawnSyncReturns<string> {
	return spawnSync(NPM, [...args], {
		cwd,
		encoding: 'utf8',
		env: { ...process.env, npm_config_cache: CACHE },
		shell: SHELL,
		windowsHide: true,
	})
}

function runNode(args: readonly string[], cwd: string): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [...args], { cwd, encoding: 'utf8', windowsHide: true })
}

// Node's own condition matching, read in declaration order.
function resolvePackageTarget(
	entry: unknown,
	conditions: readonly string[],
): TargetResolution | undefined {
	if (typeof entry === 'string') return { target: entry }
	if (isList(entry)) {
		for (const member of entry) {
			const resolved = resolvePackageTarget(member, conditions)
			if (resolved !== undefined && isPackageTarget(resolved.target)) return resolved
		}
		return undefined
	}
	if (!isRecord(entry)) return undefined
	for (const [condition, nested] of Object.entries(entry)) {
		if (condition !== 'default' && !conditions.includes(condition)) continue
		const resolved = resolvePackageTarget(nested, conditions)
		if (resolved !== undefined) return resolved
	}
	return undefined
}

// A flat entry, a condition-nested entry, and a fallback list all resolve through
// one walker. An entry may declare `types` beside `default` at its top level
// rather than inside `import`, so a fixed `entry.import.types` lookup is not
// equivalent to condition resolution.
function resolveTarget(entry: unknown, conditions: readonly string[]): string | undefined {
	return resolvePackageTarget(entry, conditions)?.target
}

// Whether a path is a physical file. TypeScript's file-existence check refuses a
// directory at the same spelling and continues to the outer package scope.
function matchesFile(path: string): boolean {
	try {
		return statSync(path).isFile()
	} catch {
		return false
	}
}

// TypeScript resolves a declaration target by accepting an existing declaration
// directly or by substituting beside a JavaScript target. A missing target leaves
// the containing condition or fallback list unresolved, so the walk continues.
function targetToDeclaration(target: string, installed: string): string | undefined {
	if (!isPackageTarget(target)) return undefined
	const declaration = target.endsWith('.cjs')
		? `${target.slice(0, -4)}.d.cts`
		: target.endsWith('.mjs')
			? `${target.slice(0, -4)}.d.mts`
			: target.endsWith('.js')
				? `${target.slice(0, -3)}.d.ts`
				: isDeclaration(target)
					? target
					: undefined
	if (declaration === undefined) return undefined
	return matchesFile(join(installed, declaration)) ? declaration : undefined
}

// The declaration TypeScript resolves through one importing format's conditions.
// Condition objects keep manifest order, and arrays keep fallback order.
function resolveDeclaration(
	entry: unknown,
	conditions: readonly string[],
	installed: string,
): string | undefined {
	if (typeof entry === 'string') return targetToDeclaration(entry, installed)
	if (isList(entry)) {
		for (const member of entry) {
			const resolved = resolveDeclaration(member, conditions, installed)
			if (resolved !== undefined) return resolved
		}
		return undefined
	}
	if (!isRecord(entry)) return undefined
	for (const [condition, nested] of Object.entries(entry)) {
		if (condition !== 'default' && !conditions.includes(condition)) continue
		const resolved = resolveDeclaration(nested, conditions, installed)
		if (resolved !== undefined) return resolved
	}
	return undefined
}

// The nearest package scope that decides a `.d.ts` declaration's module format. A
// physical nested manifest starts a scope even when it omits `type` or cannot be
// parsed. A directory at that spelling is not a manifest, so the walk continues.
function readPackageType(installed: string, target: string): unknown {
	const directory = dirname(join(installed, target))
	for (const [depth] of directory.split(/[\\/]/u).entries()) {
		const current = resolve(directory, ...Array.from({ length: depth }, () => '..'))
		const path = join(current, 'package.json')
		if (matchesFile(path)) {
			try {
				const manifest = readJson(path)
				return isRecord(manifest) ? manifest.type : undefined
			} catch {
				return undefined
			}
		}
		if (current === installed || dirname(current) === current) return undefined
	}
	return undefined
}

function resolvesBrowser(entry: unknown): boolean {
	const module = resolveTarget(entry, RUNTIME_CONDITIONS.browser)
	if (module !== undefined && module.startsWith(BROWSER_OUTPUT)) return true
	if (module === undefined) return false
	const imported = resolveTarget(entry, RUNTIME_CONDITIONS.module)
	const required = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
	return module !== imported && module !== required
}

// Whether the target selected by Node's CommonJS conditions is a module require can
// load. A JavaScript target takes its own nearest package scope. Native addons and
// extensionless targets have their own CommonJS handlers.
function resolvesCommonJS(entry: unknown, installed: string): boolean {
	const target = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
	if (target === undefined) return false
	const name = target.slice(target.lastIndexOf('/') + 1)
	if (name.endsWith('.cjs')) return true
	if (name.endsWith('.mjs')) return false
	if (name.endsWith('.node')) return true
	if (!name.includes('.')) return true
	return name.endsWith('.js') && readPackageType(installed, target) !== 'module'
}

// Whether the declaration selected by a typed CommonJS consumer admits that entry.
// A `.d.cts` declaration admits and a `.d.mts` declaration refuses. A `.d.ts`
// declaration takes its own nearest package scope.
function declaresCommonJS(entry: unknown, installed: string): boolean {
	const declaration = resolveDeclaration(entry, DECLARATION_CONDITIONS.commonjs, installed)
	if (declaration === undefined) return false
	if (declaration.endsWith('.d.cts')) return true
	if (declaration.endsWith('.d.mts')) return false
	return declaration.endsWith('.d.ts') && readPackageType(installed, declaration) !== 'module'
}

// Every target an entry names under any condition. A fallback list omits members
// Node rejects during package-target validation, because no reader can take them.
function collectTargets(entry: unknown): readonly string[] {
	if (typeof entry === 'string') return [entry]
	if (isList(entry)) return entry.flatMap(collectTargets).filter(isPackageTarget)
	if (!isRecord(entry)) return []
	return Object.values(entry).flatMap((nested) => collectTargets(nested))
}

// Whether a target is a file a runtime loads for its names, which is what a
// declaration is owed for. The extension on the target's own file name decides it,
// and a name carrying no extension is code: `require` reads such a file through its
// JavaScript handler, so an extensionless target loads and publishes names. Node
// loads `.node` through its native-addon handler. Every other extension is an asset
// a consumer reads rather than imports — a stylesheet, a WebAssembly binary, the
// `"./package.json"` manifest pointer, and a declaration alike.
// The cost is an extensionless file published for a reader, such as a `LICENSE`:
// that target reports undeclared until it is given an extension or a declaration.
function isModule(target: string): boolean {
	const name = target.slice(target.lastIndexOf('/') + 1)
	const dot = name.lastIndexOf('.')
	if (name.endsWith(ADDON_EXTENSION)) return true
	return dot === -1 || MODULE_EXTENSIONS.includes(name.slice(dot))
}

// Whether a resolved target is a declaration rather than the JavaScript a
// `default` branch answers with when the entry declares no `types` condition.
function isDeclaration(target: string): boolean {
	return DECLARATION_EXTENSIONS.some((extension) => target.endsWith(extension))
}

// The declarations the Node module, Node CommonJS, and browser drives compare
// against. Each field uses the conditions of the TypeScript consumer paired with
// that runtime. A JavaScript target resolves through TypeScript's adjacent
// declaration substitution rather than standing in for the declaration itself.
function readDeclaration(
	entry: unknown,
	installed: string,
): {
	readonly module: string | undefined
	readonly commonjs: string | undefined
	readonly browser: string | undefined
} {
	return {
		module: resolveDeclaration(entry, DECLARATION_CONDITIONS.module, installed),
		commonjs: resolveDeclaration(entry, DECLARATION_CONDITIONS.commonjs, installed),
		browser: resolveDeclaration(entry, DECLARATION_CONDITIONS.browser, installed),
	}
}

// The entries one compile driver can resolve under its own conditions.
function selectEntries(entries: readonly Entry[], conditions: readonly string[]): readonly Entry[] {
	return entries.filter(
		(entry) =>
			resolveTarget(entry.mapping, conditions) !== undefined &&
			(!conditions.includes('require') || entry.loadable),
	)
}

// The compile drivers whose conditions reach one entry under one importing format.
// A driver that resolves no target for that entry compiles nothing, so a consumer
// written under it would report a resolution failure this package never made.
function selectDrivers(entry: Entry, format: Format): readonly Resolution[] {
	return RESOLUTIONS.filter(
		(driver) => selectEntries([entry], driver.conditions[format]).length > 0,
	)
}

// Requirable entries that declare CommonJS support but a typed CommonJS consumer
// cannot compile against. A default branch resolving under the require condition
// set makes no CommonJS claim.
function selectUntypable(entries: readonly Entry[], installed: string): readonly Entry[] {
	return entries.filter(
		(entry) =>
			entry.requirable &&
			isRecord(entry.mapping) &&
			Object.hasOwn(entry.mapping, 'require') &&
			!declaresCommonJS(entry.mapping, installed),
	)
}

// One surface comparison, written as the consumer module that proves it: the
// installed entry that consumer imports, the file extension fixing its importing
// format, the names a real runtime published off it, and the driver whose scratch
// project compiles it.
interface Surface {
	readonly entry: Entry
	readonly extension: string
	readonly published: readonly string[]
	readonly driver: Resolution
}

// A scratch project over named consumer modules, written beside them so their own
// resolution reaches the installed package. Nothing is emitted and no ambient types
// are pulled in, so what the check reads is the installed declarations alone.
function writeProject(
	stage: Stage,
	name: string,
	driver: Resolution,
	files: readonly string[],
): string {
	const path = join(stage.consumer, `tsconfig.${name}.json`)
	const project = {
		compilerOptions: {
			module: driver.module,
			moduleResolution: driver.resolution,
			noEmit: true,
			skipLibCheck: true,
			strict: true,
			target: 'esnext',
			types: [],
		},
		files: [...files],
	}
	writeFile(path, `${JSON.stringify(project, undefined, '\t')}\n`)
	return path
}

// The diagnostics the compiler this workspace installs reports for one scratch
// project. The compiler runs as a command, so nothing here reaches an API that
// moves between its majors, and the located lines it prints are the verdict rather
// than the exit code, which moves between them. A line carrying no location, a line
// naming the scratch project rather than a consumer module, and anything at all on
// the error stream are faults of this proof rather than of the package under proof,
// so each is raised where it happens instead of counted against the package.
function checkProject(stage: Stage, project: string): readonly string[] {
	const result = runNode([TSC, '--noEmit', '--pretty', 'false', '-p', project], stage.consumer)
	const refused = `${result.stderr ?? ''}`.trim()
	if (refused.length > 0) {
		throw new Error(`The consumer compiler wrote ${refused} to its error stream`)
	}
	const reported: string[] = []
	for (const line of `${result.stdout ?? ''}`.split(/\r\n|\n/u)) {
		if (line.trim().length === 0) continue
		const last = reported.at(-1)
		// An elaborated diagnostic prints its detail on indented lines under its own
		// first line, so each of those joins the diagnostic it elaborates.
		if (/^\s/u.test(line) && last !== undefined) {
			reported[reported.length - 1] = `${last} ${line.trim()}`
			continue
		}
		const located = DIAGNOSTIC_PATTERN.exec(line)?.[1]
		if (located === undefined) {
			throw new Error(`The consumer compiler reported ${line}, which names no location`)
		}
		if (resolve(stage.consumer, located) === project) {
			throw new Error(`The scratch project is itself at fault: ${line}`)
		}
		reported.push(line)
	}
	if (reported.length === 0 && result.status !== 0) {
		throw new Error(`The consumer compiler refused the project: ${readOutput(result)}`)
	}
	return reported
}

// One installed entry's published names checked against its own declarations by
// the compiler this workspace installs, in the direction each divergence surfaces
// under. The runtime's key list is written into the consumer as a literal, so the
// published side comes from a real process and the declared side from the
// declarations that process's package ships, and the two can disagree. A name the
// declarations carry and the runtime does not lands on `declared`. A name the
// runtime carries and the declarations do not, and a name the declarations publish
// as a type alone, land on `surfaced`: a variable widens into the type
// `declared` annotates, and only `surfaced` reads the literal's own keys back.
// Each names the member it is about, so the failure says which export moved.
function checkSurface(stage: Stage, surface: Surface): readonly string[] {
	const slug = surface.entry.subpath.replaceAll(/[^\w]+/gu, '-')
	const name = `surface.${surface.driver.label}${slug}.${surface.extension}`
	const module = `${name}`
	const keys = surface.published.map((key) => `${JSON.stringify(key)}: true`).join(', ')
	writeFile(
		join(stage.consumer, module),
		`import * as entry from ${JSON.stringify(surface.entry.specifier)}
const published = {${keys.length === 0 ? '' : ` ${keys} `}} as const
const declared: Record<keyof typeof entry, true> = published
const surfaced: Record<keyof typeof published, true> = declared
`,
	)
	const project = writeProject(stage, name, surface.driver, [`./${module}`])
	return checkProject(stage, project).map((line) => `${surface.driver.label}: ${line}`)
}

// One consumer module importing every installed entry, written where its own
// resolution finds the installed package.
function writeConsumerProbe(stage: Stage, path: string, specifiers: readonly string[]): void {
	const names: string[] = []
	const bindings: string[] = []
	for (const [index, specifier] of specifiers.entries()) {
		const binding = `entry${String(index)}`
		names.push(binding)
		bindings.push(`import * as ${binding} from ${JSON.stringify(specifier)}`)
	}
	const source = `${bindings.join('\n')}\nexport const surface = [${names.join(', ')}]\n`
	writeFile(join(stage.consumer, path), source)
}

// The runtime key set a real process reads off one installed entry under one
// condition. The driver is a file rather than an `--eval` string, so the specifier
// travels as an argument and nothing needs escaping.
function driveRuntime(stage: Stage, specifier: string, driver: string): readonly string[] {
	const result = runNode([join(stage.consumer, driver), specifier], stage.consumer)
	if (result.status !== 0) {
		throw new Error(`Loading ${specifier} from the consumer failed: ${readOutput(result)}`)
	}
	const published: unknown = JSON.parse(result.stdout)
	if (!isNames(published)) throw new Error(`The driver printed no name list for ${specifier}`)
	return published
}

const BROWSER_PAGE = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<title>Distribution</title>
	</head>
	<body>
		<script type="module" src="./main.js"></script>
	</body>
</html>
`

function readContentType(path: string): string {
	if (path.endsWith('.html')) return 'text/html'
	if (path.endsWith('.js')) return 'text/javascript'
	if (path.endsWith('.css')) return 'text/css'
	if (path.endsWith('.json') || path.endsWith('.map')) return 'application/json'
	return 'application/octet-stream'
}

// `resolveBrowser` answers with provider options and never reports absence: its
// last resort is a channel nothing verified. So the launch is attempted and its
// rejection classified, rather than probed for and ruled on.
function describeBrowser(options: PlaywrightProviderOptions): string {
	const endpoint = options.connectOptions?.wsEndpoint
	if (endpoint !== undefined) return `the browser server at ${endpoint}`
	const executable = options.launchOptions?.executablePath
	if (executable !== undefined) return `the executable at ${executable}`
	const channel = options.launchOptions?.channel
	if (channel !== undefined) return `the ${channel} channel`
	return 'the Chromium Playwright installed for itself'
}

async function launchBrowser(options: PlaywrightProviderOptions): Promise<Browser> {
	const endpoint = options.connectOptions?.wsEndpoint
	if (endpoint !== undefined) return chromium.connect(endpoint)
	return chromium.launch({ ...options.launchOptions, headless: true })
}

// A consumer of one installed browser entry, bundled by the Vite toolchain this
// workspace already declares. Nothing is stubbed: the bundle resolves the installed
// package and its whole transitive graph as an application consuming it would.
async function bundleEntry(stage: Stage, entry: Entry): Promise<string> {
	const page = join(stage.consumer, 'pages', entry.subpath.replaceAll(/[^\w]+/gu, '-'))
	const specifier = JSON.stringify(entry.specifier)
	writeFile(join(page, 'index.html'), BROWSER_PAGE)
	writeFile(
		join(page, 'main.js'),
		`import * as entry from ${specifier}\nglobalThis.subject = Object.keys(entry).sort()\n`,
	)
	await build({
		base: './',
		build: { emptyOutDir: true, outDir: 'bundle' },
		configFile: false,
		logLevel: 'error',
		root: page,
	})
	return join(page, 'bundle')
}

// The key set the bundled module publishes in a real browser, read off the page
// after it has loaded over a loopback server. A module that never evaluated
// publishes nothing, and a page error is raised rather than compared away.
async function readBrowserExports(browser: Browser, bundle: string): Promise<readonly string[]> {
	const server = createServer((request, response) => {
		const asked = request.url === undefined || request.url === '/' ? '/index.html' : request.url
		const path = join(bundle, decodeURIComponent(asked))
		if (!path.startsWith(bundle) || !existsSync(path)) {
			response.writeHead(404)
			response.end()
			return
		}
		response.writeHead(200, { 'content-type': readContentType(path) })
		response.end(readFileSync(path))
	})
	try {
		await new Promise<void>((settle) => {
			server.listen(0, '127.0.0.1', settle)
		})
		const address = server.address()
		if (address === null || typeof address === 'string') {
			throw new Error('The bundle server bound no port')
		}
		const page = await browser.newPage()
		const failures: string[] = []
		page.on('pageerror', (error) => failures.push(String(error)))
		await page.goto(`http://127.0.0.1:${String(address.port)}/`, { waitUntil: 'load' })
		const published: unknown = await page.evaluate('globalThis.subject')
		if (failures.length > 0) throw new Error(`The bundle raised ${failures.join(' | ')}`)
		if (!isNames(published)) throw new Error('The bundled module published no name list')
		return published
	} finally {
		server.close()
	}
}

// A runtime dependency this workspace declares by a `file:` path, such as a development tarball,
// resolves against the installed package's own directory in a consumer, where no such file exists.
// The consumer overrides each one with the same file resolved against this workspace, and a
// dependency declared by a registry range is left to the registry.
function readLocalDependencies(): Readonly<Record<string, string>> {
	const manifest = readJson(join(ROOT, 'package.json'))
	const dependencies = isRecord(manifest) ? manifest['dependencies'] : undefined
	if (!isRecord(dependencies)) return {}
	const local: Record<string, string> = {}
	for (const [name, range] of Object.entries(dependencies)) {
		if (typeof range === 'string' && range.startsWith('file:'))
			local[name] = `file:${resolve(ROOT, range.slice('file:'.length))}`
	}
	return local
}

// Pack this workspace, install the archive into an isolated consumer, and read the
// published surface back off the installed tree. Every later claim reads this
// result, so a failure here is raised where it happens rather than once per entry.
function buildStage(): Stage {
	const packed = join(SCRATCH, 'packed')
	const consumer = join(SCRATCH, 'consumer')
	mkdirSync(packed, { recursive: true })
	const pack = runNpm(['pack', '--ignore-scripts', '--pack-destination', packed], ROOT)
	if (pack.status !== 0) throw new Error(`npm pack refused this workspace: ${readOutput(pack)}`)
	const archives = readdirSync(packed).filter((name) => name.endsWith('.tgz'))
	const archive = archives[0]
	if (archives.length !== 1 || archive === undefined) {
		throw new Error(`npm pack wrote no single archive: ${archives.join(', ')}`)
	}
	writeFile(
		join(consumer, 'package.json'),
		`${JSON.stringify({ ...CONSUMER_MANIFEST, overrides: readLocalDependencies() })}\n`,
	)
	writeFile(join(consumer, ESM_DRIVER), ESM_DRIVER_SOURCE)
	writeFile(join(consumer, CJS_DRIVER), CJS_DRIVER_SOURCE)
	const install = runNpm(
		['install', '--ignore-scripts', '--no-audit', '--no-fund', join(packed, archive)],
		consumer,
	)
	if (install.status !== 0) {
		throw new Error(`Installing the packed archive failed: ${readOutput(install)}`)
	}
	const name = readManifestName(join(ROOT, 'package.json'))
	const installed = join(consumer, 'node_modules', ...name.split('/'))
	const manifest = readJson(join(installed, 'package.json'))
	if (!isRecord(manifest) || !isRecord(manifest.exports)) {
		throw new Error('The installed manifest publishes no exports map')
	}
	const entries: Entry[] = []
	const targets: string[] = []
	const subpaths: string[] = []
	const undeclared: string[] = []
	const excluded: string[] = []
	for (const [subpath, entry] of Object.entries(manifest.exports)) {
		const files = collectTargets(entry)
		targets.push(...files)
		subpaths.push(subpath)
		const declaration = readDeclaration(entry, installed)
		// A subpath resolving no declaration is partitioned rather than dropped. It is a
		// defect when a runtime loads one of its targets for names, because a consumer
		// importing it compiles against nothing under `node16`. It is an excluded
		// publication otherwise: the `"./package.json"` manifest pointer and a stylesheet
		// are published for a reader rather than an importer.
		if (
			declaration.module === undefined &&
			declaration.commonjs === undefined &&
			declaration.browser === undefined
		) {
			if (files.some(isModule)) undeclared.push(subpath)
			else excluded.push(subpath)
			continue
		}
		const importTarget = resolveTarget(entry, RUNTIME_CONDITIONS.module)
		const requireTarget = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
		const browserTarget = resolveTarget(entry, RUNTIME_CONDITIONS.browser)
		const browsable = resolvesBrowser(entry)
		const shadowed = browsable && requireTarget === browserTarget
		const requirable = requireTarget !== undefined && !shadowed
		const loadable = requirable && resolvesCommonJS(entry, installed)
		entries.push({
			subpath,
			specifier: subpath === '.' ? name : `${name}${subpath.slice(1)}`,
			mapping: entry,
			declaration: {
				importable: declaration.module !== undefined,
				requirable: declaration.commonjs !== undefined,
				browsable: declaration.browser !== undefined,
			},
			browsable,
			importable: importTarget !== undefined && !(browsable && importTarget === browserTarget),
			requirable,
			loadable,
		})
	}
	return { consumer, installed, archives, entries, subpaths, undeclared, excluded, targets }
}

const SCRATCH = mkdtempSync(join(tmpdir(), 'distribution-'))
const CACHE = join(SCRATCH, 'cache')

// Installing the packed archive resolves its own runtime dependencies, so an
// unreachable registry leaves nothing to measure. Under release that is the gate
// failing; anywhere else the suite skips and names the mechanism it wanted.
//
// A module that throws while loading never reaches the `afterAll` it registered,
// so every throw here removes the scratch tree on its way out.
function openStage(): Stage | undefined {
	try {
		mkdirSync(CACHE, { recursive: true })
		if (runNpm(PING, ROOT).status !== 0) {
			if (!RELEASE) return undefined
			throw new Error(
				'The release gate requires a reachable npm registry, and npm ping did not answer',
			)
		}
		return buildStage()
	} catch (error) {
		rmSync(SCRATCH, { force: true, recursive: true })
		throw error
	}
}

const STAGE = openStage()
const STAGED = STAGE !== undefined

// The staged consumer, or a skip naming what the run could not reach. `it.skipIf`
// carries no reason, so the gate sits here where the test context can state one.
function requireStage(context: TestContext): Stage {
	if (!STAGED) {
		return context.skip('`npm ping` did not answer, so nothing was packed or installed')
	}
	return STAGE
}

// The installed `browse` entry the manifest's `bin` names, relative to the consumer's directory.
function readBrowseEntry(stage: Stage): string {
	const manifest = readJson(join(stage.installed, 'package.json'))
	const bin = isRecord(manifest) ? manifest['bin'] : undefined
	const entry = isRecord(bin) ? bin['browse'] : undefined
	if (typeof entry !== 'string') throw new Error('The installed manifest names no browse binary')
	return join(stage.installed.slice(stage.consumer.length + 1), entry)
}

// The Chromium executable the packed binary launches, or a skip naming why none resolved.
function requireBrowseExecutable(context: TestContext): string {
	const options = resolveBrowser(resolvePinnedBrowser(), process.platform, process.env)
	const executable = options.launchOptions?.executablePath ?? resolvePinnedBrowser()
	if (executable === undefined || !existsSync(executable)) {
		const cause = `${describeBrowser(options)} names no executable file`
		if (RELEASE) throw new Error(`The release gate requires a browser, and ${cause}`)
		return context.skip(`No browser to launch. ${cause}`)
	}
	return executable
}

// Which Chromium processes run, and with which profile, is read off the host's process table. A
// host without one has nothing to count, so the release gate fails there and every other run skips.
// Only Linux exposes the table, so a case behind this gate also runs where `SIGTERM` is cooperative.
function requireProcessTable(context: TestContext): void {
	if (PROCESS_ARGUMENTS_LISTED) return
	const cause = 'this host exposes no /proc table to read a Chromium command line from'
	if (RELEASE) throw new Error(`The release gate requires a process table, and ${cause}`)
	context.skip(`No Chromium process to count: ${cause}`)
}

// A FIFO standing at a journey's lock parks the server's read of the lock holder until the test
// writes one. A host that creates no FIFO at a path has no such pause, so the release gate fails
// there and every other run skips.
function requireFifo(context: TestContext): void {
	if (FIFO_PATHS) return
	const cause = 'this host creates no FIFO at a filesystem path'
	if (RELEASE) throw new Error(`The release gate requires a FIFO, and ${cause}`)
	context.skip(`No lock read to park: ${cause}`)
}

// The directory the packed binary's default root keeps its profiles in, resolved the way the
// binary's working directory resolves it, so a path the table reads compares equal.
function resolveProfiles(stage: Stage): string {
	return join(realpathSync(stage.consumer), 'tmp/browsers/.profiles')
}

// Connects a client to the packed `browse` binary the way an MCP host registers it:
// `node <installed entry>` from the consumer's own directory. The stdio client spawns its child in
// this process's working directory and takes no other, so the consumer is that directory until
// the connect settles. Every `BROWSE_` variable is set, because the client merges its environment
// over this process's own, and an empty value counts as unset.
async function connectBrowse(
	stage: Stage,
	environment: Readonly<Record<string, string>>,
): Promise<MCPClientInterface> {
	const client = createMCPClient({
		transport: createStdioClientTransport({
			command: process.execPath,
			args: [readBrowseEntry(stage)],
			env: { BROWSE_ROOT: '', BROWSE_HEADLESS: 'true', BROWSE_READONLY: '', ...environment },
		}),
		identity: { name: 'distribution-consumer', version: '1.0.0' },
		timeout: 60_000,
	})
	const previous = process.cwd()
	process.chdir(stage.consumer)
	try {
		await client.connect()
	} finally {
		process.chdir(previous)
	}
	return client
}

// Calls one tool on the packed binary and reads its text, failing on any other answer.
async function callBrowse(
	client: MCPClientInterface,
	name: string,
	args: Readonly<Record<string, unknown>>,
): Promise<string> {
	const outcome = await client.call(name, args)
	if (outcome.resultType !== 'complete' || typeof outcome.value !== 'string')
		throw new Error(`${name} answered ${JSON.stringify(outcome)}`)
	return outcome.value
}

function checkConsumerResolutions(
	stage: Stage,
	name: string,
): { readonly reported: readonly string[]; readonly silent: readonly string[] } {
	const reported: string[] = []
	const silent: string[] = []
	for (const driver of RESOLUTIONS) {
		for (const [extension, format] of FORMATS) {
			const written = selectEntries(stage.entries, driver.conditions[format])
			if (written.length === 0) continue
			const label = `${driver.label}.${extension}`
			const probe = `probe.${label}`
			const specifiers = written.map((entry) => entry.specifier)
			writeConsumerProbe(stage, probe, specifiers)
			const project = writeProject(stage, probe, driver, [`./${probe}`])
			for (const message of checkProject(stage, project)) {
				reported.push(`${label}: ${message}`)
			}
			const control = `control.${label}`
			writeConsumerProbe(stage, control, [`${name}${ABSENT_SUBPATH}`])
			const refused = writeProject(stage, control, driver, [`./${control}`])
			if (checkProject(stage, refused).length === 0) silent.push(label)
		}
	}
	return { reported, silent }
}

function checkJourneyResolutions(stage: Stage): {
	readonly reported: readonly string[]
	readonly silent: readonly string[]
} {
	const reported: string[] = []
	const silent: string[] = []
	for (const driver of RESOLUTIONS) {
		const files = ['./journeys/kettle.ts', './journeys/checkout.ts']
		const project = writeProject(stage, `journey.${driver.label}`, driver, files)
		reported.push(...checkProject(stage, project).map((line) => `${driver.label}: ${line}`))
		const refused = writeProject(stage, `journey.control.${driver.label}`, driver, [
			'./journeys/control.ts',
		])
		if (checkProject(stage, refused).length === 0) silent.push(driver.label)
	}
	return { reported, silent }
}

describe('distribution', () => {
	// The scratch tree holds the npm cache, the packed archive, and the installed
	// consumer, so its removal is registered before the suites run.
	afterAll(() => {
		rmSync(SCRATCH, { force: true, recursive: true })
	})

	describe('distribution classifiers', () => {
		it('classifies synthetic export mappings without a registry stage', () => {
			const root = join(SCRATCH, 'classifiers')
			writeFile(
				join(root, 'package.json'),
				JSON.stringify({
					type: 'commonjs',
					exports: {
						condition: { browser: './b.js', default: './n.js' },
						convention: { default: './dist/src/browser/index.js' },
						universal: { default: './shared.js' },
						'import-shared': {
							browser: './shared.mjs',
							import: './shared.mjs',
							default: './node.js',
						},
						'require-shared': {
							browser: './shared.cjs',
							require: './shared.cjs',
							default: './node.js',
						},
						node: { node: './node.js', default: './node.js' },
						silent: { 'module-sync': './x.cjs', import: './x.mjs' },
						module: { require: './x.mjs' },
						'nested-module': { require: './module/x.js' },
						'nested-commonjs': { require: './commonjs/x.js' },
						esm: { import: './x.mjs' },
					},
				}),
			)
			writeFile(join(root, 'module/package.json'), '{ "type": "module" }\n')
			writeFile(join(root, 'commonjs/package.json'), '{ "type": "commonjs" }\n')
			const manifest = readJson(join(root, 'package.json'))
			if (!isRecord(manifest) || !isRecord(manifest.exports)) {
				throw new Error('The classifier fixture declares no exports map')
			}
			const mappings = manifest.exports
			expect({
				condition: resolvesBrowser(mappings.condition),
				convention: resolvesBrowser(mappings.convention),
				universal: resolvesBrowser(mappings.universal),
				import: resolvesBrowser(mappings['import-shared']),
				require: resolvesBrowser(mappings['require-shared']),
				node: resolvesBrowser(mappings.node),
			}).toStrictEqual({
				condition: true,
				convention: true,
				universal: false,
				import: false,
				require: false,
				node: false,
			})
			expect({
				silent: resolvesCommonJS(mappings.silent, root),
				module: resolvesCommonJS(mappings.module, root),
				nestedModule: resolvesCommonJS(mappings['nested-module'], root),
				nestedCommonJS: resolvesCommonJS(mappings['nested-commonjs'], root),
				esm: resolvesCommonJS(mappings.esm, root),
			}).toStrictEqual({
				silent: true,
				module: false,
				nestedModule: false,
				nestedCommonJS: true,
				esm: false,
			})
		})
	})

	describe('installed package consumer', () => {
		it('packs one archive and installs it in isolation [requires the registry]', (context) => {
			const stage = requireStage(context)
			expect(stage.archives).toHaveLength(1)
			expect(existsSync(join(stage.installed, 'package.json'))).toBe(true)
			expect(stage.entries.length).toBeGreaterThan(0)
		})

		it('ships every relative target its exports map names [requires the registry]', (context) => {
			const stage = requireStage(context)
			const relative = stage.targets.filter((target) => target.startsWith('./'))
			expect(relative).not.toStrictEqual([])
			expect(relative.filter((target) => !existsSync(join(stage.installed, target)))).toStrictEqual(
				[],
			)
		})

		// Every published subpath is driven, excluded by name, or reported here. A dropped
		// one leaves no trace: no runtime test, no declaration comparison, and no place in
		// the resolution compile, so the run reports success for a subpath it never
		// measured.
		it('declares types for every module it publishes [requires the registry]', (context) => {
			const stage = requireStage(context)
			const partitioned = [
				...stage.entries.map((entry) => entry.subpath),
				...stage.undeclared,
				...stage.excluded,
			]
			expect(stage.undeclared).toStrictEqual([])
			expect(partitioned.sort()).toStrictEqual([...stage.subpaths].sort())
			// A driven subpath answers a runtime condition. One resolving a declaration and
			// no Node or browser target compiles for a consumer and throws when that consumer
			// loads it. Each later drive retires itself for that entry, so this assertion names
			// the subpath rather than counting it as driven.
			const unreachable = stage.entries.filter(
				(entry) => !entry.importable && !entry.requirable && !entry.browsable,
			)
			expect(unreachable.map((entry) => entry.subpath)).toStrictEqual([])
			const untypable = selectUntypable(stage.entries, stage.installed)
			expect(untypable.map((entry) => entry.subpath)).toStrictEqual([])
		})

		it('refuses a subpath its exports map does not name [requires the registry]', (context) => {
			const stage = requireStage(context)
			const name = readManifestName(join(stage.installed, 'package.json'))
			const driver = join(stage.consumer, ESM_DRIVER)
			const result = runNode([driver, `${name}${ABSENT_SUBPATH}`], stage.consumer)
			expect(result.status).not.toBe(0)
			expect(readOutput(result)).toContain('ERR_PACKAGE_PATH_NOT_EXPORTED')
		})

		// The absent subpath is the firing control: a resolution that reports nothing
		// for every published entry has not been shown to resolve anything at all. Each
		// module format carries its own control, because a format that resolves nothing
		// is silent for the same reason a resolution that resolves nothing is.
		it('compiles a consumer under every module resolution [requires the registry]', (context) => {
			const stage = requireStage(context)
			const name = readManifestName(join(stage.installed, 'package.json'))
			const { reported, silent } = checkConsumerResolutions(stage, name)
			expect(reported).toStrictEqual([])
			expect(silent).toStrictEqual([])
		})
	})

	// A module `compileBrowserJourney` generates is a consumer of the installed package: it imports
	// that package and nothing else. It is checked against the installed declarations under every
	// module resolution, beside a control the declarations refuse, then emitted by the same compiler
	// and loaded by Node with its JavaScript twin.
	describe('generated journey module', () => {
		it('type-checks against the installed declarations and loads under Node [requires the registry]', (context) => {
			const stage = requireStage(context)
			const kettle = compileBrowserJourney(BROWSER_JOURNEY_FIXTURE, { language: 'typescript' })
			const checkout = compileBrowserJourney(BROWSER_JOURNEY_ACTION_FIXTURE, {
				language: 'typescript',
			})
			const twin = compileBrowserJourney(BROWSER_JOURNEY_ACTION_FIXTURE)
			const directory = join(stage.consumer, 'journeys')
			writeFile(join(directory, 'kettle.ts'), kettle.source)
			writeFile(join(directory, 'checkout.ts'), checkout.source)
			writeFile(
				join(directory, 'control.ts'),
				kettle.source.replace('inputs.email', 'inputs.emial'),
			)
			writeFile(join(directory, 'twin.js'), twin.source)
			const { reported, silent } = checkJourneyResolutions(stage)
			expect(reported).toStrictEqual([])
			expect(silent).toStrictEqual([])
			const emit = join(stage.consumer, 'tsconfig.journey.emit.json')
			const project = {
				compilerOptions: {
					module: 'nodenext',
					moduleResolution: 'nodenext',
					outDir: './journeys/out',
					rootDir: './journeys',
					skipLibCheck: true,
					strict: true,
					target: 'esnext',
					types: [],
				},
				files: ['./journeys/kettle.ts', './journeys/checkout.ts'],
			}
			writeFile(emit, `${JSON.stringify(project, undefined, '\t')}\n`)
			const emitted = runNode([TSC, '--pretty', 'false', '-p', emit], stage.consumer)
			expect(readOutput(emitted)).toBe('')
			expect(emitted.status).toBe(0)
			const loaded = ['out/kettle.js', 'out/checkout.js', 'twin.js'].map((file) =>
				driveRuntime(stage, pathToFileURL(join(directory, file)).href, ESM_DRIVER),
			)
			expect(loaded).toStrictEqual([['execute'], ['execute'], ['execute']])
		})
	})

	describe.each(STAGE?.entries ?? [])('installed entry $subpath', (entry) => {
		it.runIf(entry.importable)(
			'publishes what it declares to a Node import, and no more',
			(context) => {
				const stage = requireStage(context)
				// The exports-map walk resolved a declaration a typed importer reads, so an
				// entry reaching this drive without one is reported for that rather than for
				// what a consumer of a missing declaration goes on to say.
				if (!entry.declaration.importable) {
					throw new Error(`${entry.subpath} publishes no import declaration`)
				}
				const published = driveRuntime(stage, entry.specifier, ESM_DRIVER)
				const drivers = selectDrivers(entry, 'module')
				expect(drivers).not.toStrictEqual([])
				const reported = drivers.flatMap((driver) =>
					checkSurface(stage, { entry, extension: 'ts', published, driver }),
				)
				expect(reported).toStrictEqual([])
			},
		)

		it.runIf(entry.requirable)(
			'publishes what it declares to a Node require, and no more',
			(context) => {
				const stage = requireStage(context)
				if (!entry.declaration.requirable) {
					throw new Error(`${entry.subpath} publishes no require declaration`)
				}
				const published = driveRuntime(stage, entry.specifier, CJS_DRIVER)
				// A subpath whose `require` resolves to a module that no typed CommonJS
				// consumer can compile against carries no declared side to compare here, and
				// whether it may publish one at all is the untypable set's question rather
				// than this drive's. The preceding runtime drive ran either way.
				const drivers = selectDrivers(entry, 'commonjs')
				expect(drivers).not.toStrictEqual([])
				const reported = drivers.flatMap((driver) =>
					checkSurface(stage, { entry, extension: 'cts', published, driver }),
				)
				expect(reported).toStrictEqual([])
			},
		)

		it.runIf(entry.browsable)(
			'publishes what it declares to a real browser, and no more [requires a browser]',
			async (context) => {
				const stage = requireStage(context)
				if (!entry.declaration.browsable) {
					throw new Error(`${entry.subpath} publishes no browser declaration`)
				}
				const options = resolveBrowser(resolvePinnedBrowser(), process.platform, process.env)
				const browser = await launchBrowser(options).catch((error: unknown) => {
					const cause = `${describeBrowser(options)} was rejected: ${String(error)}`
					if (RELEASE) throw new Error(`The release gate requires a browser, and ${cause}`)
					return context.skip(`No browser launched. ${cause}`)
				})
				try {
					const bundle = await bundleEntry(stage, entry)
					const published = await readBrowserExports(browser, bundle)
					// A browser consumer reads the installed declarations through a bundler, so
					// that is the one driver this face answers under.
					const reported = checkSurface(stage, {
						entry,
						extension: 'ts',
						published,
						driver: BROWSER_DRIVER,
					})
					expect(reported).toStrictEqual([])
				} finally {
					await browser.close()
				}
			},
		)
	})

	// The `browse` binary as a consumer installs it: spawned from the installed tree through the mcp
	// package's stdio client, it lists its vocabulary without Chromium, then drives the pinned
	// Chromium through one journey whose files land under the consumer's own `tmp/browsers`. The later
	// cases read the host's process table and the profiles directory for the Chromium each server
	// launches: one launch for concurrent first calls, one profile per server, and none left after the
	// server's input ends or it receives `SIGTERM`.
	describe('packed browse binary', () => {
		it(
			'lists the vocabulary without Chromium, then records, saves, lists, edits, and replays a journey [requires the registry and a browser]',
			{ timeout: 240_000 },
			async (context) => {
				const stage = requireStage(context)
				const root = join(stage.consumer, 'tmp/browsers')
				const teardown = createTeardown()
				try {
					const absent = await connectBrowse(stage, {
						BROWSE_EXECUTABLE: join(stage.consumer, 'missing/chrome'),
					})
					teardown.add(() => absent.disconnect())
					expect((await absent.tools()).map((tool) => tool.name)).toStrictEqual(BROWSE_VOCABULARY)
					await absent.disconnect()
					// Setup creates the profiles directory before it launches; each failed launch removes its own profile.
					expect(readdirSync(join(root, '.profiles'))).toStrictEqual([])

					const executable = requireBrowseExecutable(context)
					const fixtures = await createFixtureServer()
					teardown.add(() => fixtures.destroy())
					const client = await connectBrowse(stage, { BROWSE_EXECUTABLE: executable })
					teardown.add(() => client.disconnect())
					const url = fixtures.url('/late')
					expect(await callBrowse(client, 'navigate', { url })).toMatch(/^Navigated to /u)
					expect(await callBrowse(client, 'record', { journey: 'reveal-code' })).toMatch(
						/^Recording reveal-code; /u,
					)
					const view = await callBrowse(client, 'read', { from: 1, search: 'the reveal button' })
					const ref = requireValue(
						/button "Reveal" \[ref=(e\d+)\]/u.exec(view)?.[1],
						`no Reveal in ${view}`,
					)
					expect(await callBrowse(client, 'click', { ref })).toContain(
						`Clicked button "Reveal" [ref=${ref}]`,
					)
					expect(await callBrowse(client, 'wait', { text: FIXTURE_LATE_TEXT })).toContain(
						`"${FIXTURE_LATE_TEXT}" is on the page.`,
					)
					expect(
						await callBrowse(client, 'save', { description: 'Reveals the confirmation code' }),
					).toMatch(/^Saved reveal-code with 2 steps\./u)
					const listing = await callBrowse(client, 'journeys', { from: 1 })
					expect(listing.split(/\r\n|\n/u)).toStrictEqual([
						'journeys (3 lines)',
						`1: reveal-code "Reveals the confirmation code" starts at ${url}`,
						'2: s1 click button "Reveal"',
						`3: s2 wait "${FIXTURE_LATE_TEXT}"`,
						'[lines 1–3 of 3; the whole listing]',
					])
					const edited = await callBrowse(client, 'edit', {
						journey: 'reveal-code',
						edits: [
							{ operation: 'add', step: { action: 'navigate', arguments: { url } }, before: 's1' },
						],
					})
					expect(edited).toMatch(/^Edited reveal-code\./u)
					expect(edited).toContain(`2: s3 navigate ${url}\n3: s1 click button "Reveal"`)
					const replayed = await callBrowse(client, 'replay', { journey: 'reveal-code' })
					expect(replayed.split(/\r\n|\n/u)[0]).toBe('Replayed reveal-code: 3 of 3 steps.')
					const runs = readdirSync(join(root, 'reveal-code/runs'))
					expect(runs).toHaveLength(1)
					expect(
						existsSync(join(root, 'reveal-code/runs', requireValue(runs[0], 'no run'), 'run.json')),
					).toBe(true)
					expect(readdirSync(join(root, '.profiles'))).toHaveLength(1)
					// Closing the client ends the child's input, and the server's teardown removes the profile.
					await client.disconnect()
					expect(readdirSync(join(root, '.profiles'))).toStrictEqual([])
				} finally {
					await teardown.destroy()
				}
			},
		)

		// One stdio channel carries one client, so the two first calls share a server: at the default
		// size the server launches one Chromium at start, and both calls run on the browser it leases.
		it(
			'launches one Chromium in one profile for two first calls sent at once, and ends both when the client closes [requires the registry and a browser]',
			{ timeout: 120_000 },
			async (context) => {
				const stage = requireStage(context)
				const executable = requireBrowseExecutable(context)
				requireProcessTable(context)
				const profiles = resolveProfiles(stage)
				const before = readProfiles(profiles)
				const teardown = createTeardown()
				teardown.add(() => destroyChromiumProcesses(profiles))
				try {
					const client = await connectBrowse(stage, { BROWSE_EXECUTABLE: executable })
					teardown.add(() => client.disconnect())
					const views = await Promise.all([
						callBrowse(client, 'read', { from: 1, search: 'the page' }),
						callBrowse(client, 'read', { from: 1, search: 'the title' }),
					])
					expect(views).toStrictEqual([
						expect.stringMatching(/^page /u),
						expect.stringMatching(/^page /u),
					])
					const created = readProfiles(profiles).filter((profile) => !before.includes(profile))
					expect(created).toHaveLength(1)
					const browsers = readChromiumProcesses(profiles).filter((running) => running.browser)
					expect(browsers.map((running) => running.profile)).toStrictEqual(created)
					await client.disconnect()
					expect(readChromiumProcesses(profiles)).toStrictEqual([])
					expect(readProfiles(profiles)).toStrictEqual(before)
				} finally {
					await teardown.destroy()
				}
			},
		)

		it(
			'gives two servers in one consumer directory a Chromium and a profile each, and ending one leaves the other [requires the registry and a browser]',
			{ timeout: 120_000 },
			async (context) => {
				const stage = requireStage(context)
				const executable = requireBrowseExecutable(context)
				requireProcessTable(context)
				const profiles = resolveProfiles(stage)
				const before = readProfiles(profiles)
				const teardown = createTeardown()
				teardown.add(() => destroyChromiumProcesses(profiles))
				try {
					const first = await connectBrowse(stage, { BROWSE_EXECUTABLE: executable })
					teardown.add(() => first.disconnect())
					const second = await connectBrowse(stage, { BROWSE_EXECUTABLE: executable })
					teardown.add(() => second.disconnect())
					await Promise.all([
						callBrowse(first, 'read', { from: 1, search: 'the page' }),
						callBrowse(second, 'read', { from: 1, search: 'the page' }),
					])
					const created = readProfiles(profiles).filter((profile) => !before.includes(profile))
					expect(created).toHaveLength(2)
					const browsers = readChromiumProcesses(profiles).filter((running) => running.browser)
					expect(browsers.map((running) => running.profile).sort()).toStrictEqual(created)
					await first.disconnect()
					const remaining = readChromiumProcesses(profiles).filter((running) => running.browser)
					expect(remaining).toHaveLength(1)
					expect(browsers).toContainEqual(remaining[0])
					expect(
						readProfiles(profiles).filter((profile) => !before.includes(profile)),
					).toStrictEqual(remaining.map((running) => running.profile))
					await second.disconnect()
					expect(readChromiumProcesses(profiles)).toStrictEqual([])
					expect(readProfiles(profiles)).toStrictEqual(before)
				} finally {
					await teardown.destroy()
				}
			},
		)

		// The child is spawned directly rather than through the stdio client, whose close signals it,
		// so each ending reaches the server alone and the child's own exit status is read.
		it.for(BROWSE_ENDINGS)(
			'ends its Chromium and removes its profile within the tool deadline on %s [requires the registry and a browser]',
			{ timeout: 120_000 },
			async (ending, context) => {
				const stage = requireStage(context)
				const executable = requireBrowseExecutable(context)
				requireProcessTable(context)
				const profiles = resolveProfiles(stage)
				const before = readProfiles(profiles)
				const teardown = createTeardown()
				teardown.add(() => destroyChromiumProcesses(profiles))
				try {
					const child = new BrowseChild(readBrowseEntry(stage), stage.consumer, {
						BROWSE_EXECUTABLE: executable,
						BROWSE_HEADLESS: 'true',
					})
					teardown.add(() => child.destroy())
					expect(await startBrowseChild(child)).toMatch(/^page /u)
					const created = readProfiles(profiles).filter((profile) => !before.includes(profile))
					expect(created).toHaveLength(1)
					const browsers = readChromiumProcesses(profiles).filter((running) => running.browser)
					expect(browsers.map((running) => running.profile)).toStrictEqual(created)
					const started = performance.now()
					endBrowseChild(child, ending)
					expect(await child.ending).toStrictEqual({ code: 0, signal: null })
					expect(performance.now() - started).toBeLessThan(BROWSER_TOOL_TIMEOUT_MS)
					expect(readChromiumProcesses(profiles)).toStrictEqual([])
					expect(readProfiles(profiles)).toStrictEqual(before)
					expect(child.stderr).toBe('')
				} finally {
					await teardown.destroy()
				}
			},
		)

		// The edit's initial snapshot read parks on a FIFO. A direct store advances the restored
		// snapshot before that read receives revision 1, so the edit meets revision 2 inside its lock.
		// The packed core toolset must recognize the server's BrowserError and render staleness.
		it(
			'refuses an edit whose journey moved after the tool read it with the stale sentence [requires the registry and a browser]',
			{ timeout: 120_000 },
			async (context) => {
				const stage = requireStage(context)
				const executable = requireBrowseExecutable(context)
				requireFifo(context)
				const root = join(stage.consumer, 'tmp/browsers')
				const name = 'stale-edit'
				const snapshot = join(root, name, BROWSER_JOURNEY_SNAPSHOT_FILE)
				const teardown = createTeardown()
				try {
					const fixtures = await createFixtureServer()
					teardown.add(() => fixtures.destroy())
					const client = await connectBrowse(stage, { BROWSE_EXECUTABLE: executable })
					teardown.add(() => client.disconnect())
					const url = fixtures.url('/late')
					expect(await callBrowse(client, 'record', { journey: name })).toMatch(
						/^Recording stale-edit; /u,
					)
					expect(await callBrowse(client, 'navigate', { url })).toMatch(/^Navigated to /u)
					expect(await callBrowse(client, 'save', { description: 'Opens the late page' })).toMatch(
						/^Saved stale-edit with 1 step\./u,
					)
					const original = readFileSync(snapshot, 'utf8')
					rmSync(snapshot)
					createFifo(snapshot)
					teardown.add(() => rmSync(snapshot, { force: true }))
					const edit = {
						journey: name,
						edits: [
							{ operation: 'add', step: { action: 'navigate', arguments: { url } }, before: 's1' },
						],
					}
					const refusal = client.call('edit', edit).then(
						() => undefined,
						(error: unknown) => error,
					)
					const writer = await openFifoWriter(snapshot, { budget: 30_000 })
					teardown.add(() => writer.close())
					rmSync(snapshot)
					writeFileSync(snapshot, original)
					const store = createFileBrowserJourneyStore({ root })
					const read = requireValue(await store.get(name), `no ${name} under ${root}`)
					expect(read.revision).toBe(1)
					expect(
						(
							await store.set(read.journey, {
								...(read.revision === undefined ? {} : { revision: read.revision }),
							})
						).revision,
					).toBe(2)
					await writer.writeFile(original)
					await writer.close()
					expect(await refusal).toHaveProperty(
						'message',
						`Journey ${name} changed since you read it; call journeys, then edit again.`,
					)
					expect((await store.get(name))?.revision).toBe(2)
				} finally {
					await teardown.destroy()
				}
			},
		)
	})

	// The server bundle reaches core through the specifier the build maps `@src/core` to. A server
	// file that reaches core by a relative path inlines that module instead, and the bundle then holds
	// a second copy of each binding it imports, so an `instanceof` check across the two copies fails.
	describe('packed server bundle', () => {
		it('recognizes branded errors across module formats and installed copies [requires the registry]', (context) => {
			const stage = requireStage(context)
			const copy = `${stage.installed}-error-copy`
			cpSync(stage.installed, copy, { recursive: true })
			const result = runNode(
				[
					'--input-type=module',
					'--eval',
					`import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
const require = createRequire(import.meta.url)
const copies = []
for (const root of ${JSON.stringify([stage.installed, copy])}) {
	copies.push(await import(pathToFileURL(join(root, 'dist/src/core/index.js')).href))
	copies.push(require(join(root, 'dist/src/core/index.cjs')))
}
assert.equal(new Set(copies.map((copy) => copy.BrowserError)).size, copies.length)
assert.equal(new Set(copies.map((copy) => copy.BrowserStepError)).size, copies.length)
for (const source of copies) {
	class Child extends source.BrowserError {
		constructor() { super('REMOTE', 'child'); this.name = 'Child' }
	}
	class Step extends source.BrowserStepError {
		constructor(action) { super('s1', action); this.name = 'Step' }
	}
	const action = { action: 'wait', arguments: {}, outcome: 'timeout', receipt: 'timeout', elapsed: 1 }
	const error = new source.BrowserError('REMOTE', 'failure', { retry: false })
	const step = new source.BrowserStepError('s1', action)
	for (const [name, value] of [['BrowserError', error], ['BrowserStepError', step]]) {
		const brand = Symbol.for('@orkestrel/browser.' + name)
		const descriptor = Object.getOwnPropertyDescriptor(value, brand)
		assert.equal(descriptor.value, value)
		assert.equal(descriptor.enumerable, false)
		assert.equal(descriptor.writable, false)
		const plain = {}
		Object.defineProperty(plain, brand, { value: plain })
		for (const target of copies) {
			const guard = target['is' + name]
			assert.equal(guard(value), true)
			assert.equal(guard(name === 'BrowserError' ? new Child() : new Step(action)), true)
			assert.equal(guard(Object.assign(new Error('failure'), { code: value.code, action })), false)
			assert.equal(guard(new Proxy(value, {})), false)
			assert.equal(guard(plain), false)
		}
	}
	for (const target of copies) {
		for (const context of [new (class Context { retry = false })(), Object.assign(() => {}, { retry: false }), { point: { x: NaN, y: Infinity }, values: [-Infinity] }]) {
			assert.equal(target.isBrowserError(new source.BrowserError('REMOTE', 'failure', context)), true)
		}
		for (const value of [new (class Action { constructor() { Object.assign(this, action) } })(), Object.defineProperties(() => {}, Object.getOwnPropertyDescriptors(action))]) {
			assert.equal(target.isBrowserStepError(new source.BrowserStepError('s1', value)), true)
		}
		for (const [field, value] of Object.entries({ action: 1, arguments: null, outcome: 'unknown', receipt: 1, elapsed: '1', start: false, target: {}, tab: {}, secret: 1, stage: 'unknown', reason: 'unknown' })) {
			assert.equal(target.isBrowserStepError(new source.BrowserStepError('s1', { ...action, [field]: value })), false)
		}
		assert.equal(target.isBrowserError(new source.BrowserError('unknown', 'failure')), false)
		assert.equal(target.isBrowserError(new source.BrowserError('REMOTE', 'failure', null)), false)
	}
}
`,
				],
				stage.consumer,
			)
			expect(result.error).toBeUndefined()
			expect(readOutput(result)).toBe('')
			expect(result.status).toBe(0)
		})

		it('imports BrowserError from the core bundle and declares no core binding of its own [requires the registry]', (context) => {
			const stage = requireStage(context)
			const bundle = readFileSync(join(stage.installed, 'dist/src/server/index.js'), 'utf8')
			const core = readBundleImports(bundle, '../core/index.js')
			expect(core.imported).toContain('BrowserError')
			expect(core.redeclared).toStrictEqual([])
		})
	})
})
