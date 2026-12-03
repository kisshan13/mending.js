import { AsyncLocalStorage } from 'node:async_hooks'

export interface FrameContext {
	runtimeId?: string
	traceId?: string
	executionId?: string
	frameId?: string
	parentFrameId?: string
	callableId?: string
	pendingParentFrameId?: string
}

export class InstrumentationContext {
	private storage = new AsyncLocalStorage<FrameContext>()

	run<T>(context: FrameContext, callback: () => T): T {
		return this.storage.run(context, callback)
	}

	getStore() {
		return this.storage.getStore()
	}

	child(context: FrameContext, callback: () => any) {
		return this.storage.run(
			{
				...this.storage.getStore(),
				...context,
			},
			callback
		)
	}
}
