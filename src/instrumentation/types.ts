export type InstrumentationEventType =
	| 'runtime:start'
	| 'runtime:resume'
	| 'runtime:spawn'
	| 'runtime:wait'
	| 'runtime:completed'
	| 'runtime:error'
	| 'runtime:shutdown'
	| 'frame:start'
	| 'frame:completed'
	| 'frame:error'

export interface InstrumentationEvent {
	type: InstrumentationEventType
	timestamp: number

	runtimeId?: string
	traceId: string
	executionId?: string
	frameId?: string
	parentFrameId?: string
	callableId?: string

	data?: Record<string, any>
}
