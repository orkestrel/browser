// Traces: src/core/BrowserDownload.ts:105-119
// Traces: src/core/BrowserPage.ts:1984-1992

interface DownloadProgressReentryState {
	slot: 'empty' | 'first' | 'second'
	firstStatus: 'pending' | 'complete' | 'aborted'
	firstAbortedEvent: boolean
	secondStatus: 'none' | 'pending' | 'complete'
	phase: 'idle' | 'emittingProgress' | 'done'
}

const state: DownloadProgressReentryState = {
	slot: 'empty',
	firstStatus: 'pending',
	firstAbortedEvent: false,
	secondStatus: 'none',
	phase: 'idle',
}

export function beginFirst(): void {
	if (state.slot !== 'empty' || state.phase !== 'idle') return
	state.slot = 'first'
}

export function deliverFirstComplete(): void {
	if (state.slot !== 'first' || state.firstStatus !== 'pending' || state.phase !== 'idle') return
	state.slot = 'empty'
	state.firstStatus = 'complete'
	state.phase = 'emittingProgress'
}

export function reenterAbort(): void {
	if (state.phase !== 'emittingProgress') return
	if (state.firstStatus !== 'pending') return
	state.firstStatus = 'aborted'
	state.firstAbortedEvent = true
}

export function reenterBeginSecond(): void {
	if (state.phase !== 'emittingProgress' || state.secondStatus !== 'none') return
	state.slot = 'second'
	state.secondStatus = 'pending'
}

export function finishFirstProgress(): void {
	if (state.phase !== 'emittingProgress') return
	state.phase = 'done'
}

export function deliverSecondComplete(): void {
	if (state.phase !== 'done' || state.secondStatus !== 'pending') return
	if (state.slot !== 'second') return
	state.slot = 'empty'
	state.secondStatus = 'complete'
}

export function noAbortAfterComplete(): boolean {
	return !state.firstAbortedEvent
}

export function reusedGuidPreserved(): boolean {
	return state.secondStatus !== 'pending' || state.slot === 'second'
}

export function completedSecondClearsSlot(): boolean {
	return state.secondStatus !== 'complete' || state.slot === 'empty'
}
