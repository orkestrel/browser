import type { TLACase } from '@orkestrel/test'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	executeScenarios,
	filterMatrixDistinct,
	renderMatrixFindings,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { listTLASpecs, readTLASpec, scanTLA, scanTLACitations } from '@orkestrel/test/server'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'
import {
	buildCDPClientScenarios,
	buildToolAdmissionSubjects,
	CDP_CLIENT_EVENTS,
	CDP_CLIENT_SPOKEN_RULES,
	CDP_CLIENT_STATES,
	collectCDPClientCases,
	collectToolAdmissionCases,
	createCDPClientScenarioContext,
	TOOL_ADMISSION_BOOLEANS,
	TOOL_ADMISSION_RESERVED,
	TOOL_ADMISSION_SPOKEN_RULES,
} from './setup.js'
import {
	appendRawBrowserMatrixRow,
	BROWSER_LIFECYCLE_EVENTS,
	BROWSER_LIFECYCLE_SPOKEN_RULES,
	BROWSER_LIFECYCLE_STATES,
	buildBrowserScenarios,
	collectBrowserCases,
	createBrowserScenarioContext,
	readBrowserMatrix,
	TLA_CASES,
	TLA_FIXTURES_DIRECTORY,
	WORKSPACE_ROOT,
} from './setupServer.js'

const BROWSER_MATRIX = readBrowserMatrix('browser')
const CDP_CLIENT_MATRIX = readBrowserMatrix('cdp-client')
const TOOL_ADMISSION_MATRIX = readBrowserMatrix('tool-admission')

describe('browser lifecycle transition matrix proofs', () => {
	it('passes structural validation with zero conflicts and zero owed rows', () => {
		const findings = scanMatrix(BROWSER_MATRIX)

		expect(BROWSER_MATRIX.findings).toEqual([])
		expect(BROWSER_MATRIX.rows).toHaveLength(27)
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
		expect(collectMatrixOwed([BROWSER_MATRIX])).toEqual([])
	})

	it('proves state-event completeness, determinism, reachability, terminal immutability, and zero sinks', () => {
		const ruled = scanMatrixTransitions(BROWSER_MATRIX, {
			states: [...BROWSER_LIFECYCLE_STATES],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'ruled',
		})
		const today = scanMatrixTransitions(BROWSER_MATRIX, {
			states: [...BROWSER_LIFECYCLE_STATES],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(renderMatrixFindings(ruled)).toBe('')
		expect(renderMatrixFindings(today)).toBe('')
		expect(ruled).toEqual([])
		expect(today).toEqual([])
	})

	it('covers every declared Browser state and event in condition columns', () => {
		const missingStates = scanMatrixUnlisted(BROWSER_MATRIX, 'from', [...BROWSER_LIFECYCLE_STATES])
		const missingEvents = scanMatrixUnlisted(BROWSER_MATRIX, 'event', [...BROWSER_LIFECYCLE_EVENTS])

		expect(renderMatrixFindings(missingStates)).toBe('')
		expect(renderMatrixFindings(missingEvents)).toBe('')
		expect(missingStates).toEqual([])
		expect(missingEvents).toEqual([])
	})

	it('grounds every rationale sentence in matching condition checks', () => {
		const findings = scanMatrixSpoken(BROWSER_MATRIX, BROWSER_LIFECYCLE_SPOKEN_RULES)

		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
	})

	it('reaches every rule row and verifies all 64 real Browser transitions without silent outcomes', async () => {
		const subjects = buildMatrixSubjects({
			from: BROWSER_LIFECYCLE_STATES,
			event: BROWSER_LIFECYCLE_EVENTS,
		})
		const cases = filterMatrixDistinct(await collectBrowserCases())

		expect(cases).toHaveLength(64)
		expect(renderMatrixFindings(scanMatrixIdle(BROWSER_MATRIX, subjects, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(BROWSER_MATRIX, subjects, 'to', 'today'))).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(BROWSER_MATRIX, subjects, 'outcome', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(BROWSER_MATRIX, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(BROWSER_MATRIX, cases, 'ruled'))).toBe('')
	}, 30_000)

	it('drives all 64 StateScenario transitions sequentially through executeScenarios', async () => {
		const scenarios = buildBrowserScenarios(BROWSER_MATRIX)

		await executeScenarios(scenarios, () => createBrowserScenarioContext())

		expect(scenarios).toHaveLength(64)
	}, 30_000)
})

describe('browser matrix planted negative controls', () => {
	it('catches a dropped transition row through scanMatrixTransitions and scanMatrixCases', async () => {
		const mutated = dropMatrixRow(BROWSER_MATRIX, 'browser-1')
		const transitionFindings = scanMatrixTransitions(mutated, {
			states: [...BROWSER_LIFECYCLE_STATES],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})
		const cases = await collectBrowserCases()
		const caseFindings = scanMatrixCases(mutated, cases, 'today')

		expect(
			transitionFindings.some((finding) => finding.detail.includes('missing transition cell')),
		).toBe(true)
		expect(caseFindings.some((finding) => finding.rule === 'outcome')).toBe(true)
	}, 30_000)

	it('catches a planted outcome conflict through scanMatrix and scanMatrixTransitions', () => {
		const mutated = appendMatrixConflict(BROWSER_MATRIX, 'browser-6', 'to', 'idle', 'browser-999')
		const staticFindings = scanMatrix(mutated)
		const transitionFindings = scanMatrixTransitions(mutated, {
			states: [...BROWSER_LIFECYCLE_STATES],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(staticFindings.some((finding) => finding.rule === 'conflict')).toBe(true)
		expect(
			transitionFindings.some((finding) => finding.detail.includes('conflicting transitions')),
		).toBe(true)
	})

	it('catches an unreachable state through scanMatrixTransitions', () => {
		const mutated = appendRawBrowserMatrixRow(
			'browser',
			'| browser-999 | orphan | connectOk | orphan | noOp | Orphaned state loop. | holds | |',
		)
		const findings = scanMatrixTransitions(mutated, {
			states: [...BROWSER_LIFECYCLE_STATES, 'orphan'],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some((finding) => finding.detail.includes('state is unreachable from initial')),
		).toBe(true)
	})

	it('catches a terminal-state exit through scanMatrixTransitions', () => {
		const mutated = replaceMatrixOutcome(BROWSER_MATRIX, 'browser-26', 'to', 'idle')
		const findings = scanMatrixTransitions(mutated, {
			states: [...BROWSER_LIFECYCLE_STATES],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some((finding) => finding.detail.includes('terminal state transitions to idle')),
		).toBe(true)
	})

	it('catches a non-terminal sink state through scanMatrixTransitions', () => {
		const withSink = appendRawBrowserMatrixRow(
			'browser',
			`| browser-25 | idle | destroy | sink | destroyed | Enters sink state. | holds | |\n| browser-28 | connectedAttached | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-29 | connectedOwned | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-30 | disconnectedResumable | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-31 | disconnectedDetached | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-32 | errorDetached | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-33 | errorResumable | destroy | destroyed | destroyed | Enters destroyed. | holds | |\n| browser-34 | idle \\| connectedAttached \\| connectedOwned \\| disconnectedResumable \\| disconnectedDetached \\| errorDetached \\| errorResumable | close | destroyed | destroyed | Closes to destroyed. | holds | |\n| browser-35 | sink | ${BROWSER_LIFECYCLE_EVENTS.join(' \\| ')} | sink | noOp | Loops inside sink state. | holds | |`,
			['browser-25'],
		)
		const findings = scanMatrixTransitions(withSink, {
			states: [...BROWSER_LIFECYCLE_STATES, 'sink'],
			events: [...BROWSER_LIFECYCLE_EVENTS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some(
				(finding) =>
					finding.id === 'sink' &&
					finding.detail.includes('reachable non-terminal state has no outgoing exit'),
			),
		).toBe(true)
	})

	it('catches an unlisted catalog value and ungrounded prose', () => {
		const unlisted = scanMatrixUnlisted(BROWSER_MATRIX, 'event', [
			...BROWSER_LIFECYCLE_EVENTS,
			'restart',
		])
		const unspoken = scanMatrixSpoken(
			replaceMatrixWhy(TOOL_ADMISSION_MATRIX, 'tool-admission-1', 'Skipped due to debugging flag.'),
			TOOL_ADMISSION_SPOKEN_RULES,
		)

		expect(unlisted).toEqual([
			{ id: 'restart', rule: 'column', detail: 'no row names it as a event' },
		])
		expect(unspoken.length).toBeGreaterThan(0)
	})
})

describe('cdp-client lifecycle transition matrix proofs', () => {
	it('passes structural, transition, catalog, spoken, idle, silent, and live case scans', async () => {
		const subjects = buildMatrixSubjects({ from: CDP_CLIENT_STATES, event: CDP_CLIENT_EVENTS })
		const cases = filterMatrixDistinct(await collectCDPClientCases())

		expect(CDP_CLIENT_MATRIX.findings).toEqual([])
		expect(CDP_CLIENT_MATRIX.rows).toHaveLength(18)
		expect(scanMatrix(CDP_CLIENT_MATRIX)).toEqual([])
		expect(scanMatrixSpoken(CDP_CLIENT_MATRIX, CDP_CLIENT_SPOKEN_RULES)).toEqual([])
		expect(scanMatrixUnlisted(CDP_CLIENT_MATRIX, 'from', CDP_CLIENT_STATES)).toEqual([])
		expect(scanMatrixUnlisted(CDP_CLIENT_MATRIX, 'event', CDP_CLIENT_EVENTS)).toEqual([])
		expect(
			scanMatrixTransitions(CDP_CLIENT_MATRIX, {
				states: CDP_CLIENT_STATES,
				events: CDP_CLIENT_EVENTS,
				initial: ['disconnected'],
			}),
		).toEqual([])
		expect(scanMatrixIdle(CDP_CLIENT_MATRIX, subjects, 'today')).toEqual([])
		expect(scanMatrixSilent(CDP_CLIENT_MATRIX, subjects, 'to', 'today')).toEqual([])
		expect(scanMatrixSilent(CDP_CLIENT_MATRIX, subjects, 'outcome', 'today')).toEqual([])
		expect(scanMatrixCases(CDP_CLIENT_MATRIX, cases, 'today')).toEqual([])
		expect(cases).toHaveLength(21)

		const scenarios = buildCDPClientScenarios(CDP_CLIENT_MATRIX)
		await executeScenarios(scenarios, () => createCDPClientScenarioContext())
		expect(scenarios).toHaveLength(21)
	})

	it('catches planted cdp-client faults using matrix mutators', () => {
		const dropped = dropMatrixRow(CDP_CLIENT_MATRIX, 'cdp-client-1')
		const conflicted = appendMatrixConflict(
			CDP_CLIENT_MATRIX,
			'cdp-client-1',
			'to',
			'disconnected',
			'cdp-client-999',
		)
		const bogus = replaceMatrixOutcome(CDP_CLIENT_MATRIX, 'cdp-client-1', 'to', 'unknown')
		const unlisted = scanMatrixUnlisted(CDP_CLIENT_MATRIX, 'event', [
			...CDP_CLIENT_EVENTS,
			'reconnect',
		])

		expect(
			scanMatrixTransitions(dropped, {
				states: CDP_CLIENT_STATES,
				events: CDP_CLIENT_EVENTS,
				initial: ['disconnected'],
			}).length,
		).toBeGreaterThan(0)
		expect(scanMatrix(conflicted).some((finding) => finding.rule === 'conflict')).toBe(true)
		expect(
			scanMatrixTransitions(bogus, {
				states: CDP_CLIENT_STATES,
				events: CDP_CLIENT_EVENTS,
				initial: ['disconnected'],
			}).length,
		).toBeGreaterThan(0)
		expect(unlisted.length).toBeGreaterThan(0)
	})
})

describe('tool-admission multi-axis matrix proofs', () => {
	it('passes structural, catalog, spoken, idle, silent, and live BrowserToolset case scans', async () => {
		const subjects = buildToolAdmissionSubjects()
		const cases = filterMatrixDistinct(await collectToolAdmissionCases())

		expect(TOOL_ADMISSION_MATRIX.findings).toEqual([])
		expect(TOOL_ADMISSION_MATRIX.rows).toHaveLength(11)
		expect(scanMatrix(TOOL_ADMISSION_MATRIX)).toEqual([])
		expect(scanMatrixSpoken(TOOL_ADMISSION_MATRIX, TOOL_ADMISSION_SPOKEN_RULES)).toEqual([])
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'reserved', TOOL_ADMISSION_RESERVED)).toEqual(
			[],
		)
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'journeys', TOOL_ADMISSION_BOOLEANS)).toEqual(
			[],
		)
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'held', TOOL_ADMISSION_BOOLEANS)).toEqual([])
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'pattern', TOOL_ADMISSION_BOOLEANS)).toEqual(
			[],
		)
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'schema', TOOL_ADMISSION_BOOLEANS)).toEqual([])
		expect(scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'debugging', TOOL_ADMISSION_BOOLEANS)).toEqual(
			[],
		)
		expect(scanMatrixIdle(TOOL_ADMISSION_MATRIX, subjects, 'today')).toEqual([])
		expect(scanMatrixSilent(TOOL_ADMISSION_MATRIX, subjects, 'decision', 'today')).toEqual([])
		expect(scanMatrixSilent(TOOL_ADMISSION_MATRIX, subjects, 'reason', 'today')).toEqual([])
		expect(scanMatrixCases(TOOL_ADMISSION_MATRIX, cases, 'today')).toEqual([])
		expect(cases).toHaveLength(80)
	})

	it('catches planted tool-admission faults using matrix mutators', async () => {
		const dropped = dropMatrixRow(TOOL_ADMISSION_MATRIX, 'tool-admission-11')
		const conflicted = appendMatrixConflict(
			TOOL_ADMISSION_MATRIX,
			'tool-admission-1',
			'decision',
			'admit',
			'tool-admission-999',
		)
		const flipped = replaceMatrixOutcome(
			TOOL_ADMISSION_MATRIX,
			'tool-admission-10',
			'reason',
			'held',
		)
		const cases = filterMatrixDistinct(await collectToolAdmissionCases())

		expect(
			scanMatrixSilent(dropped, buildToolAdmissionSubjects(), 'decision', 'today').length,
		).toBeGreaterThan(0)
		expect(scanMatrix(conflicted).some((finding) => finding.rule === 'conflict')).toBe(true)
		expect(
			scanMatrixCases(flipped, cases, 'today').some((finding) => finding.rule === 'outcome'),
		).toBe(true)
		expect(
			scanMatrixUnlisted(TOOL_ADMISSION_MATRIX, 'reserved', [...TOOL_ADMISSION_RESERVED, 'admin'])
				.length,
		).toBeGreaterThan(0)
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		const names = TLA_CASES.map((entry: TLACase) => entry.name)
		expect(listTLASpecs(TLA_FIXTURES_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_FIXTURES_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(WORKSPACE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
