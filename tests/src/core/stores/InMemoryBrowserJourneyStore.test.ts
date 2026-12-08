import { describe, expect, it } from 'vitest'
import { InMemoryBrowserJourneyStore } from '@src/core'
import { BROWSER_JOURNEY_STORE_CASES } from '../../../setup.js'

describe('InMemoryBrowserJourneyStore', () => {
	it.for(BROWSER_JOURNEY_STORE_CASES)('runs $title', async (entry, context) => {
		for await (const received of entry.run(() => new InMemoryBrowserJourneyStore())) {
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
