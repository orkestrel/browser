// Traces: src/core/BrowserNetworkManager.ts:179-197
// Traces: src/core/BrowserNetworkManager.ts:271-291

interface NetworkStartDestroyState {
	startPhase: 'idle' | 'subscribing' | 'enabling' | 'configuring' | 'started' | 'rolledBack'
	destroyed: boolean
	subscribed: boolean
	networkEnabled: boolean
	fetchEnabled: boolean
}

const state: NetworkStartDestroyState = {
	startPhase: 'idle',
	destroyed: false,
	subscribed: false,
	networkEnabled: false,
	fetchEnabled: false,
}

export function beginStart(): void {
	if (state.startPhase !== 'idle' || state.destroyed) return
	state.startPhase = 'subscribing'
}

export function finishSubscribe(): void {
	if (state.startPhase !== 'subscribing') return
	state.subscribed = true
	if (state.destroyed) {
		state.subscribed = false
		state.startPhase = 'rolledBack'
		return
	}
	state.startPhase = 'enabling'
}

export function finishNetworkEnable(): void {
	if (state.startPhase !== 'enabling') return
	state.networkEnabled = true
	if (state.destroyed) {
		state.fetchEnabled = false
		state.networkEnabled = false
		state.subscribed = false
		state.startPhase = 'rolledBack'
		return
	}
	state.startPhase = 'configuring'
}

export function finishConfigure(): void {
	if (state.startPhase !== 'configuring') return
	state.fetchEnabled = true
	if (state.destroyed) {
		state.fetchEnabled = false
		state.networkEnabled = false
		state.subscribed = false
		state.startPhase = 'rolledBack'
		return
	}
	state.startPhase = 'started'
}

export function destroy(): void {
	if (state.destroyed) return
	state.destroyed = true
	if (state.fetchEnabled) state.fetchEnabled = false
	if (state.networkEnabled) state.networkEnabled = false
	if (state.subscribed) state.subscribed = false
	if (state.startPhase === 'started') state.startPhase = 'rolledBack'
}

export function neverStartedWhenDestroyed(): boolean {
	return !state.destroyed || state.startPhase !== 'started'
}

export function noNetworkLeakWhenRolledBack(): boolean {
	return state.startPhase !== 'rolledBack' || !state.networkEnabled
}

export function noFetchLeakWhenRolledBack(): boolean {
	return state.startPhase !== 'rolledBack' || !state.fetchEnabled
}

export function noSubscribeLeakWhenRolledBack(): boolean {
	return state.startPhase !== 'rolledBack' || !state.subscribed
}
