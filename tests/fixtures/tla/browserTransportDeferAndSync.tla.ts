// Traces: src/server/Browser.ts:479-556
// Traces: src/server/Browser.ts:640-655
// Traces: src/server/Browser.ts:711-735
// Traces: src/server/Browser.ts:875-914

interface BrowserTransportDeferAndSyncState {
	status: 'idle' | 'syncing' | 'connected' | 'disconnected' | 'destroyed'
	syncInFlight: boolean
	lossTimerArmed: boolean
	reconnected: boolean
	staleDisconnect: boolean
	destroyedDuringSync: boolean
	connectEmitted: boolean
}

const state: BrowserTransportDeferAndSyncState = {
	status: 'idle',
	syncInFlight: false,
	lossTimerArmed: false,
	reconnected: false,
	staleDisconnect: false,
	destroyedDuringSync: false,
	connectEmitted: false,
}

export function startConnect(): void {
	if (state.status !== 'idle') return
	state.status = 'syncing'
	state.syncInFlight = true
}

export function finishSync(): void {
	if (!state.syncInFlight) return
	state.syncInFlight = false
	if (state.status === 'destroyed') return
	state.connectEmitted = true
	state.status = 'connected'
}

export function dropTransport(): void {
	if (state.status !== 'connected') return
	state.lossTimerArmed = true
	state.reconnected = false
}

export function disconnectAndReconnect(): void {
	if (state.status !== 'connected') return
	state.lossTimerArmed = false
	state.reconnected = true
}

export function fireLossTimer(): void {
	if (!state.lossTimerArmed) return
	state.lossTimerArmed = false
	if (state.status === 'connected' && state.reconnected) state.staleDisconnect = true
	if (state.status === 'connected') state.status = 'disconnected'
}

export function destroy(): void {
	if (state.status === 'destroyed') return
	state.status = 'destroyed'
	if (state.syncInFlight) state.destroyedDuringSync = true
	state.lossTimerArmed = false
}

export function noTimerArmedWhenDestroyed(): boolean {
	return state.status !== 'destroyed' || !state.lossTimerArmed
}

export function noStaleDisconnectAfterReconnect(): boolean {
	return !state.staleDisconnect
}

export function noEmitAfterDestroy(): boolean {
	return !state.destroyedDuringSync || !state.connectEmitted
}
