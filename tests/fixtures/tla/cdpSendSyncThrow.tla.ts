// Traces: src/core/CDPClient.ts:139-168

interface CDPSendSyncThrowState {
	phase: 'idle' | 'sending' | 'pending' | 'resolved' | 'rejected'
	pendingRegistered: boolean
	timerArmed: boolean
	abortListenerAttached: boolean
}

const state: CDPSendSyncThrowState = {
	phase: 'idle',
	pendingRegistered: false,
	timerArmed: false,
	abortListenerAttached: false,
}

export function beginSend(): void {
	if (state.phase !== 'idle') return
	state.pendingRegistered = true
	state.timerArmed = true
	state.abortListenerAttached = true
	state.phase = 'sending'
}

export function transportSyncThrow(): void {
	if (state.phase !== 'sending') return
	state.pendingRegistered = false
	state.timerArmed = false
	state.abortListenerAttached = false
	state.phase = 'rejected'
}

export function transportAccepted(): void {
	if (state.phase !== 'sending') return
	state.phase = 'pending'
}

export function transportAsyncReject(): void {
	if (state.phase !== 'pending') return
	state.pendingRegistered = false
	state.timerArmed = false
	state.abortListenerAttached = false
	state.phase = 'rejected'
}

export function receiveReply(): void {
	if (state.phase !== 'pending') return
	state.pendingRegistered = false
	state.timerArmed = false
	state.abortListenerAttached = false
	state.phase = 'resolved'
}

export function triggerTimeoutOrAbort(): void {
	if (state.phase !== 'pending') return
	state.pendingRegistered = false
	state.timerArmed = false
	state.abortListenerAttached = false
	state.phase = 'rejected'
}

export function noPendingWhenSettled(): boolean {
	return (state.phase !== 'resolved' && state.phase !== 'rejected') || !state.pendingRegistered
}

export function noTimerWhenSettled(): boolean {
	return (state.phase !== 'resolved' && state.phase !== 'rejected') || !state.timerArmed
}

export function noAbortListenerWhenSettled(): boolean {
	return (state.phase !== 'resolved' && state.phase !== 'rejected') || !state.abortListenerAttached
}
