import type { BackendEventName, EventMap, EventBus } from '../../contracts/events';

export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Map<
    BackendEventName,
    Set<(payload: never) => void>
  >();

  on<K extends BackendEventName>(
    type: K,
    handler: (payload: EventMap[K]) => void,
  ): () => void {
    const set =
      (this.handlers.get(type) as Set<(payload: EventMap[K]) => void> | undefined) ??
      new Set<(payload: EventMap[K]) => void>();
    set.add(handler);
    this.handlers.set(type, set as Set<(payload: never) => void>);
    return () => this.off(type, handler);
  }

  emit<K extends BackendEventName>(type: K, payload: EventMap[K]): void {
    const set = this.handlers.get(type) as
      | Set<(payload: EventMap[K]) => void>
      | undefined;
    set?.forEach((handler) => handler(payload));
  }

  off<K extends BackendEventName>(
    type: K,
    handler: (payload: EventMap[K]) => void,
  ): void {
    const set = this.handlers.get(type) as
      | Set<(payload: EventMap[K]) => void>
      | undefined;
    set?.delete(handler);
  }
}
