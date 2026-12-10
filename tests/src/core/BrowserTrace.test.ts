import { BrowserTrace } from '../../../src/core/BrowserTrace.js'
/**
 * src/core/BrowserTrace.ts tests.
 *
 * Tracing arms a `Tracing.tracingComplete` subscription, ends the trace, then drains the
 * IO stream Chromium hands back. Each case drives a real tracer over the in-memory CDP
 * transport, pushes the completion event through the transport the way Chromium would,
 * and reads the assembled bytes.
 */

import { describe, expect, it } from 'vitest'
import { BrowserFixtureValue } from '../../setup.js'
import { isBrowserError } from '@src/core'
import { createAttachedPage, createRecordingWriter, readCDPParams, replyOk } from '../../setup.js'

describe('BrowserTracing', () => {
	it('refuses a second start while the first start is pending', async () => {
		const { page, client, transport } = await createAttachedPage()
		const sent = Promise.withResolvers<number>()
		transport.onSend('Tracing.start', (message) => sent.resolve(message.id))
		const tracing = new BrowserTrace(page)
		try {
			const starting = tracing.start()
			const id = await sent.promise
			await expect(tracing.start()).rejects.toThrow('Browser tracing is already active')
			expect(readCDPParams(transport, 'Tracing.start')).toHaveLength(1)
			transport.reply(id, {})
			await starting
			expect(tracing.active).toBe(true)
		} finally {
			await client.close()
		}
	})

	it('refuses a stop while the first start is pending', async () => {
		const { page, client, transport } = await createAttachedPage()
		const sent = Promise.withResolvers<number>()
		transport.onSend('Tracing.start', (message) => sent.resolve(message.id))
		const tracing = new BrowserTrace(page)
		try {
			const starting = tracing.start()
			const id = await sent.promise
			await expect(tracing.stop()).rejects.toThrow('Browser tracing is not active')
			expect(readCDPParams(transport, 'Tracing.end')).toEqual([])
			transport.reply(id, {})
			await starting
			expect(tracing.active).toBe(true)
		} finally {
			await client.close()
		}
	})

	it('waits for a draining stop before starting and keeps each capture stream separate', async () => {
		const { page, client, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'IO.close')
		const draining = Promise.withResolvers<number>()
		const streams = new BrowserFixtureValue(0)
		const order: string[] = []
		transport.onSend('Tracing.end', (message) => {
			streams.value += 1
			transport.reply(message.id, {})
			transport.event('Tracing.tracingComplete', { stream: `stream-${streams.value}` }, 'session-1')
		})
		transport.onSend('IO.read', (message) => {
			if (message.params?.['handle'] === 'stream-1') draining.resolve(message.id)
			else transport.reply(message.id, { data: 'second', eof: true })
		})
		const tracing = new BrowserTrace(page)
		try {
			await tracing.start()
			const stopping = tracing.stop().then((trace) => {
				order.push('stopped')
				return trace
			})
			const id = await draining.promise
			const starting = tracing.start().then(() => order.push('started'))
			expect(readCDPParams(transport, 'Tracing.start')).toHaveLength(1)
			expect(tracing.active).toBe(false)
			transport.reply(id, { data: 'first', eof: true })
			const first = await stopping
			await starting
			const second = await tracing.stop()
			expect(order).toEqual(['stopped', 'started'])
			expect(new TextDecoder().decode(first.bytes)).toBe('first')
			expect(new TextDecoder().decode(second.bytes)).toBe('second')
			expect(readCDPParams(transport, 'IO.close')).toEqual([
				{ handle: 'stream-1' },
				{ handle: 'stream-2' },
			])
		} finally {
			await client.close()
		}
	})

	it('admits a start after a failed start and becomes active', async () => {
		const { page, client, transport } = await createAttachedPage()
		const starts = new BrowserFixtureValue(0)
		transport.onSend('Tracing.start', (message) => {
			starts.value += 1
			if (starts.value === 1) transport.fail(message.id, 'start failed')
			else transport.reply(message.id, {})
		})
		const tracing = new BrowserTrace(page)
		try {
			await expect(tracing.start()).rejects.toThrow('start failed')
			expect(tracing.active).toBe(false)
			await expect(tracing.start()).resolves.toBeUndefined()
			expect(tracing.active).toBe(true)
		} finally {
			await client.close()
		}
	})

	it('reports a missing trace completion as TIMEOUT', async () => {
		const { page, client, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		const tracing = new BrowserTrace(page)
		try {
			await tracing.start()
			await expect(tracing.stop()).rejects.toMatchObject({
				code: 'TIMEOUT',
				context: { operation: 'stop' },
			})
		} finally {
			await client.close()
		}
	}, 40000)
	it('closes the IO stream and avoids writing when codec refuses a chunk', async () => {
		const { page, client, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		replyOk(transport, 'IO.read', { data: 'aa==', base64Encoded: true, eof: true })
		replyOk(transport, 'IO.close')
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', { stream: 'invalid-stream' }, 'session-1')
		})
		const writer = createRecordingWriter()
		const tracing = new BrowserTrace(page, { writer })
		try {
			await tracing.start({ path: 'trace.json' })
			await expect(tracing.stop()).rejects.toMatchObject({ code: 'PROTOCOL' })
			expect(readCDPParams(transport, 'IO.close')).toEqual([{ handle: 'invalid-stream' }])
			expect(writer.calls).toEqual([])
			expect(tracing.active).toBe(false)
		} finally {
			await client.close()
		}
	})
	it('starts with the default categories and reports active between start and stop', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		const tracing = new BrowserTrace(page)

		expect(tracing.active).toBe(false)
		await tracing.start()
		expect(tracing.active).toBe(true)

		expect(readCDPParams(transport, 'Tracing.start')).toStrictEqual([
			{
				transferMode: 'ReturnAsStream',
				traceConfig: { includedCategories: ['devtools.timeline', 'v8.execute'] },
			},
		])
	})

	it('appends the screenshot and sampling categories when either is requested', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		const tracing = new BrowserTrace(page)

		await tracing.start({ categories: ['custom'], screenshots: true, samples: true })

		expect(readCDPParams(transport, 'Tracing.start')[0]?.['traceConfig']).toStrictEqual({
			includedCategories: [
				'custom',
				'disabled-by-default-devtools.screenshot',
				'disabled-by-default-v8.cpu_profiler',
			],
		})
	})

	it('drains every stream chunk into one payload and closes the handle', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		replyOk(transport, 'IO.close')
		const reads = new BrowserFixtureValue(0)
		transport.onSend('IO.read', (message) => {
			reads.value += 1
			transport.reply(
				message.id,
				reads.value === 1 ? { data: 'ab', eof: false } : { data: 'c', eof: true },
			)
		})
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', { stream: 'stream-1' }, 'session-1')
		})
		const tracing = new BrowserTrace(page)

		await tracing.start()
		const trace = await tracing.stop()

		expect(new TextDecoder().decode(trace.bytes)).toBe('abc')
		expect(trace.path).toBeUndefined()
		expect(readCDPParams(transport, 'IO.close')).toStrictEqual([{ handle: 'stream-1' }])
		expect(tracing.active).toBe(false)
	})

	it('writes the trace to the configured path through the writer', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		replyOk(transport, 'IO.close')
		replyOk(transport, 'IO.read', { data: 'trace', eof: true })
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', { stream: 'stream-1' }, 'session-1')
		})
		const writer = createRecordingWriter()
		const tracing = new BrowserTrace(page, { writer })

		await tracing.start({ path: 'traces/run.json' })
		const trace = await tracing.stop()

		expect(trace.path).toBe('traces/run.json')
		expect(writer.calls.map((call) => call.path)).toStrictEqual(['traces/run.json'])
		expect(new TextDecoder().decode(writer.calls[0]?.data)).toBe('trace')
	})

	it('refuses a path when no writer is configured', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		replyOk(transport, 'IO.close')
		replyOk(transport, 'IO.read', { data: 'trace', eof: true })
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', { stream: 'stream-1' }, 'session-1')
		})
		const tracing = new BrowserTrace(page)

		await tracing.start({ path: 'traces/run.json' })

		await expect(tracing.stop()).rejects.toThrow('Browser trace path requires a configured writer')
	})

	it('refuses a second start and a stop with nothing running', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		const tracing = new BrowserTrace(page)

		await expect(tracing.stop()).rejects.toThrow('Browser tracing is not active')
		await tracing.start()
		await expect(tracing.start()).rejects.toThrow('Browser tracing is already active')
	})

	it('stays inactive and unsubscribes when the start frame fails', async () => {
		const { page, transport } = await createAttachedPage()
		transport.onSend('Tracing.start', (message) => transport.fail(message.id, 'start failed'))
		const tracing = new BrowserTrace(page)

		await expect(tracing.start()).rejects.toThrow('start failed')

		expect(tracing.active).toBe(false)
		await expect(tracing.stop()).rejects.toThrow('Browser tracing is not active')
	})

	it('rejects a completion event that names no stream', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', {}, 'session-1')
		})
		const tracing = new BrowserTrace(page)

		await tracing.start()

		await expect(tracing.stop()).rejects.toSatisfy(isBrowserError)
		expect(tracing.active).toBe(false)
	})

	it('stops an active trace on destroy and is a no-op otherwise', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'Tracing.start')
		replyOk(transport, 'Tracing.end')
		replyOk(transport, 'IO.close')
		replyOk(transport, 'IO.read', { data: 'trace', eof: true })
		transport.onSend('Tracing.end', () => {
			transport.event('Tracing.tracingComplete', { stream: 'stream-1' }, 'session-1')
		})
		const tracing = new BrowserTrace(page)

		await tracing.destroy()
		expect(transport.sent).toStrictEqual([])

		await tracing.start()
		await tracing.destroy()

		expect(tracing.active).toBe(false)
		expect(transport.sent.map((message) => message.method)).toContain('Tracing.end')
	})
})
