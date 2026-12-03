import { Frame } from '../runtime/frame.js'
import { InstrumentationContext, FrameContext } from './context.js'
import { EventCollector } from './collector.js'

const FRAME_INSTALLATION = Symbol.for('mending.js.frame-instrumentation')

type FrameCall = Frame['call']

interface FrameInstallation {
	original: FrameCall
	wrapper: FrameCall
	handlers: Set<FrameInstrumentation>
}

function getInstallation(): FrameInstallation | undefined {
	return (Frame.prototype.call as any)[FRAME_INSTALLATION]
}

export class FrameInstrumentation {
	private installed = false

	constructor(
		private context: InstrumentationContext,
		private collector: EventCollector
	) {}

	install() {
		if (this.installed) {
			return this
		}

		let installation = getInstallation()

		if (!installation) {
			const original = Frame.prototype.call
			const handlers = new Set<FrameInstrumentation>()

			const wrapper = async function (this: Frame, ...args: any[]) {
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
			} as FrameCall

			Object.defineProperty(wrapper, FRAME_INSTALLATION, {
				value: {
					original,
					wrapper,
					handlers,
				},
			})

			Frame.prototype.call = wrapper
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

		if (
			installation &&
			installation.handlers.size === 0 &&
			Frame.prototype.call === installation.wrapper
		) {
			Frame.prototype.call = installation.original
		}

		this.installed = false

		return this
	}

	private invoke(
		frame: Frame,
		args: any[],
		next: () => Promise<any>
	): Promise<any> {
		const current = this.context.getStore()

		if (!current) {
			return next()
		}

		const parentFrameId = current.frameId ?? current.pendingParentFrameId

		if (current.pendingParentFrameId) {
			delete current.pendingParentFrameId
		}

		const frameContext: FrameContext = {
			...current,
			frameId: frame.getId(),
			parentFrameId,
			callableId: frame.callable.getIdentifier(),
		}

		this.collector.push({
			type: 'frame:start',
			timestamp: Date.now(),
			runtimeId: frameContext.runtimeId,
			traceId: frameContext.traceId ?? 'unknown',
			executionId: frameContext.executionId,
			frameId: frameContext.frameId,
			parentFrameId: frameContext.parentFrameId,
			callableId: frameContext.callableId,
		})

		return this.context.run(frameContext, async () => {
			try {
				const result = await next()

				this.collector.push({
					type: 'frame:completed',
					timestamp: Date.now(),
					runtimeId: frameContext.runtimeId,
					traceId: frameContext.traceId ?? 'unknown',
					executionId: frameContext.executionId,
					frameId: frameContext.frameId,
					parentFrameId: frameContext.parentFrameId,
					callableId: frameContext.callableId,
					data: {
						resultType: result?.type,
					},
				})

				return result
			} catch (error) {
				this.collector.push({
					type: 'frame:error',
					timestamp: Date.now(),
					runtimeId: frameContext.runtimeId,
					traceId: frameContext.traceId ?? 'unknown',
					executionId: frameContext.executionId,
					frameId: frameContext.frameId,
					parentFrameId: frameContext.parentFrameId,
					callableId: frameContext.callableId,
					data: {
						error: String(error),
					},
				})

				throw error
			}
		})
	}
}
