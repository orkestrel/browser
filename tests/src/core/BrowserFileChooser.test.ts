/**
 * src/core/BrowserFileChooser.ts tests.
 *
 * Each case drives the real class over a real `BrowserPage` on the in-memory CDP transport
 * and asserts on the `DOM.setFileInputFiles` frames it produced.
 */

import { describe, expect, it } from 'vitest'
import { BrowserFixtureValue } from '../../setup.js'
import { BrowserFileChooser } from '../../../src/core/BrowserFileChooser.js'
import { createAttachedPage, readCDPParams, replyOk } from '../../setup.js'

describe('BrowserFileChooser', () => {
	it('reports whether the intercepted input accepts several files', async () => {
		const { page } = await createAttachedPage()

		expect(new BrowserFileChooser(page, { backend: 7, multiple: true }).multiple).toBe(true)
		expect(new BrowserFileChooser(page, { backend: 7, multiple: false }).multiple).toBe(false)
	})

	it('uploads the named files against the intercepted backend node', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'DOM.setFileInputFiles')
		const chooser = new BrowserFileChooser(page, { backend: 42, multiple: true })

		await chooser.upload(['one.txt', 'two.txt'])

		expect(readCDPParams(transport, 'DOM.setFileInputFiles')).toStrictEqual([
			{ backendNodeId: 42, files: ['one.txt', 'two.txt'] },
		])
	})

	it('dismisses by clearing the input selection', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'DOM.setFileInputFiles')
		const chooser = new BrowserFileChooser(page, { backend: 42, multiple: false })

		await chooser.dismiss()

		expect(readCDPParams(transport, 'DOM.setFileInputFiles')).toStrictEqual([
			{ backendNodeId: 42, files: [] },
		])
	})

	it('accepts one file and an empty list on a single-file chooser but refuses several', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'DOM.setFileInputFiles')

		await expect(
			new BrowserFileChooser(page, { backend: 1, multiple: false }).upload(['one.txt']),
		).resolves.toBeUndefined()
		await expect(
			new BrowserFileChooser(page, { backend: 1, multiple: false }).upload([]),
		).resolves.toBeUndefined()
		await expect(
			new BrowserFileChooser(page, { backend: 1, multiple: false }).upload(['one.txt', 'two.txt']),
		).rejects.toThrow('Single file chooser cannot accept multiple files')

		expect(readCDPParams(transport, 'DOM.setFileInputFiles')).toHaveLength(2)
	})

	it('refuses a second decision after an upload or a dismissal', async () => {
		const { page, transport } = await createAttachedPage()
		replyOk(transport, 'DOM.setFileInputFiles')
		const uploaded = new BrowserFileChooser(page, { backend: 1, multiple: true })
		const dismissed = new BrowserFileChooser(page, { backend: 1, multiple: true })

		await uploaded.upload(['one.txt'])
		await dismissed.dismiss()

		await expect(uploaded.dismiss()).rejects.toThrow('Browser file chooser is already handled')
		await expect(dismissed.upload(['one.txt'])).rejects.toThrow(
			'Browser file chooser is already handled',
		)
	})

	it('stays unhandled when its frame fails, so it can be decided again', async () => {
		const { page, transport } = await createAttachedPage()
		const attempts = new BrowserFixtureValue(0)
		transport.onSend('DOM.setFileInputFiles', (message) => {
			attempts.value += 1
			if (attempts.value === 1) transport.fail(message.id, 'input detached')
			else transport.reply(message.id, {})
		})
		const chooser = new BrowserFileChooser(page, { backend: 1, multiple: true })

		await expect(chooser.upload(['one.txt'])).rejects.toThrow('input detached')
		await expect(chooser.dismiss()).resolves.toBeUndefined()
		expect(attempts.value).toBe(2)
	})
})
