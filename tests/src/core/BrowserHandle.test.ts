import { describe, expect, it } from 'vitest'
import { BrowserFixtureValue } from '../../setup.js'
import { isBrowserError } from '@src/core'
import { BrowserHandle } from '../../../src/core/BrowserHandle.js'
import { createConnectedCDPClient, replyOk } from '../../setup.js'

describe('BrowserHandle', () => {
	it('calls functions by value against the retained object', async () => {
		const { client, transport } = await createConnectedCDPClient()
		replyOk(transport, 'Runtime.callFunctionOn', { result: { value: 42 } })
		const handle = new BrowserHandle(client, { session: 'session-1', id: 'object-1' })

		expect(await handle.call('function(value) { return this.count + value }', [2])).toBe(42)
		expect(transport.sent[0]?.params).toEqual({
			objectId: 'object-1',
			functionDeclaration: 'function(value) { return this.count + value }',
			arguments: [{ value: 2 }],
			awaitPromise: true,
			returnByValue: true,
		})
	})

	it('creates a child handle only when Chromium returns an object id', async () => {
		const { client, transport } = await createConnectedCDPClient()
		const object = new BrowserFixtureValue(true)
		transport.onSend('Runtime.callFunctionOn', (message) => {
			transport.reply(message.id, {
				result: object.value ? { objectId: 'object-2' } : { value: 1 },
			})
		})
		const handle = new BrowserHandle(client, { session: 'session-1', id: 'object-1' })

		expect((await handle.property('child'))?.id).toBe('object-2')
		object.value = false
		expect(await handle.property('primitive')).toBeUndefined()
	})

	it('disposes idempotently and rejects later operations', async () => {
		const { client, transport } = await createConnectedCDPClient()
		replyOk(transport, 'Runtime.releaseObject')
		const handle = new BrowserHandle(client, { session: 'session-1', id: 'object-1' })

		await handle.destroy()
		await handle.destroy()

		expect(
			transport.sent.filter((message) => message.method === 'Runtime.releaseObject'),
		).toHaveLength(1)
		await expect(handle.value()).rejects.toSatisfy(isBrowserError)
	})
})
