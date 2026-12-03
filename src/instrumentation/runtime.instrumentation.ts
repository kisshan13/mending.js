import Runtime, { RuntimeInstrumentationHooks } from '../runtime/core.js'
import { Frame } from '../runtime/frame.js'
import { generateId } from '../runtime/utils.js'
import { InstrumentationContext, FrameContext } from './context.js'
import { EventCollector } from './collector.js'
import { InstrumentationEventType } from './types.js'
import { FrameInstrumentation } from './frame.instrumentation.js'

const RUNTIME_INSTALLATION = Symbol.for('mending.js.runtime-instrumentation')

type RuntimeExecute = Runtime['execute']

interface RuntimeInstallation {
	original: RuntimeExecute
	wrapper: RuntimeExecute
	handlers: Set<RuntimeInstrumentation>
}

function getInstallation(): RuntimeInstallation | undefined {
	return (Runtime.prototype.execute as any)[RUNTIME_INSTALLATION]
}

export class RuntimeInstrumentation {
	private frameInstrumentation: FrameInstrumentation
	private installed = false
	private runtimeCleanups = new Map<Runtime, () => void>()

	constructor(
		private context: InstrumentationContext,
		private collector: EventCollector
	) {
		this.frameInstrumentation = new FrameInstrumentation(context, collector)
	}

	install() {
		if (this.installed) {
			return this
		}

		this.frameInstrumentation.install()

		let installation = getInstallation()

		if (!installation) {
			const original = Runtime.prototype.execute
			const handlers = new Set<RuntimeInstrumentation>()

			const wrapper = async function (this: Runtime, ...args: any[]) {
				const currentInstallation = getInstallation()
				const currentHandlers = currentInstallation
					? Array.from(currentInstallation.handlers)
					: []

				const invoke = (index: number): Promise<any> => {
					const handler = currentHandlers[index]

					if (!handler) {
						return original.apply(this, args)
					}

					return handler.invoke(this, args, () => invoke(index + 1))
				}

				return invoke(0)
			} as RuntimeExecute

			Object.defineProperty(wrapper, RUNTIME_INSTALLATION, {
				value: {
					original,
					wrapper,
					handlers,
				},
			})

			Runtime.prototype.execute = wrapper
			installation = getInstallation()
		}

		installation!.handlers.add(this)
		this.installed = true

		return this
	}

	uninstall() {
		if (!this.installed) {
			return this
		}

		const installation = getInstallation()
		installation?.handlers.delete(this)

		this.runtimeCleanups.forEach((cleanup) => cleanup())
		this.runtimeCleanups.clear()
		this.frameInstrumentation.uninstall()

		if (
			installation &&
			installation.handlers.size === 0 &&
			Runtime.prototype.execute === installation.wrapper
		) {
			Runtime.prototype.execute = installation.original
		}

		this.installed = false

		return this
	}

	private invoke(
		runtime: Runtime,
		args: any[],
		next: () => Promise<any>
	): Promise<any> {
		this.ensureRuntimeHooks(runtime)

		const current = this.context.getStore()
		const runtimeId = runtime.getRuntimeId()
		const frameParent = current?.frameId
		const frameContext: FrameContext = {
			...current,
			runtimeId,
			traceId: current?.traceId ?? generateId(),
			executionId: generateId(),
			frameId: undefined,
			parentFrameId: frameParent,
			pendingParentFrameId: undefined,
		}

		this.emit('runtime:start', frameContext, runtime)

		return this.context.run(frameContext, async () => {
			try {
				const result = await next()

				this.emit('runtime:completed', frameContext, runtime, {
					frameId: result?.frameId,
					data: {
						resultType: result?.type,
					},
				})

				return result
			} catch (error) {
				this.emit('runtime:error', frameContext, runtime, {
					data: {
						error: String(error),
					},
				})

				throw error
			}
		})
	}

	private ensureRuntimeHooks(runtime: Runtime) {
		if (this.runtimeCleanups.has(runtime)) {
			return
		}

		const hooks: RuntimeInstrumentationHooks = {
			onResume: (frame) => {
				this.emit('runtime:resume', this.context.getStore(), runtime, {
					frameId: frame.getId(),
					callableId: frame.callable.getIdentifier(),
				})
			},
			onSpawn: (parentFrame, childFrame, spawnIdentifier) => {
				const current = this.context.getStore()

				if (current) {
					current.pendingParentFrameId = parentFrame.getId()
				}

				this.emit('runtime:spawn', current, runtime, {
					frameId: childFrame.getId(),
					parentFrameId: parentFrame.getId(),
					callableId: spawnIdentifier,
					data: {
						spawnIdentifier,
					},
				})
			},
			onWait: (frame) => {
				this.emit('runtime:wait', this.context.getStore(), runtime, {
					frameId: frame.getId(),
					callableId: frame.callable.getIdentifier(),
				})
			},
			onShutdown: () => {
				this.emit('runtime:shutdown', this.context.getStore(), runtime)
			},
		}

		this.runtimeCleanups.set(runtime, runtime.addInstrumentationHooks(hooks))
	}

	private emit(
		type: InstrumentationEventType,
		context: FrameContext | undefined,
		runtime: Runtime,
		overrides: {
			frameId?: string
			parentFrameId?: string
			callableId?: string
			data?: Record<string, any>
		} = {}
	) {
		this.collector.push({
			type,
			timestamp: Date.now(),
			runtimeId: context?.runtimeId ?? runtime.getRuntimeId(),
			traceId: context?.traceId ?? 'unknown',
			executionId: context?.executionId,
			frameId: overrides.frameId,
			parentFrameId: overrides.parentFrameId,
			callableId: overrides.callableId,
			data: overrides.data,
		})
	}
}
