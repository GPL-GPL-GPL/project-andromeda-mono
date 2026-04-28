import type {
  GalaxyObjectDescriptor,
  GalaxyObjectFactory,
  GalaxyObjectHandle
} from "./objectRegistry";

export class MissingGalaxyObjectFactoryError extends Error {
  public constructor(kind: string) {
    super(`No galaxy object factory registered for kind: ${kind}`);
    this.name = "MissingGalaxyObjectFactoryError";
  }
}

/**
 * Routes descriptor lifecycle calls by object kind. The registry owns
 * create/update/dispose ordering; this router keeps individual factories
 * narrowly focused on one visual object family.
 */
export class RoutedGalaxyObjectFactory<
  TDescriptor extends GalaxyObjectDescriptor = GalaxyObjectDescriptor,
  THandle extends GalaxyObjectHandle<TDescriptor> = GalaxyObjectHandle<TDescriptor>
> implements GalaxyObjectFactory<TDescriptor, THandle> {
  public constructor(
    private readonly factories: Readonly<Record<string, GalaxyObjectFactory>>
  ) {}

  public create(descriptor: TDescriptor): THandle {
    return this.factoryFor(descriptor.kind).create(descriptor) as THandle;
  }

  public update(
    handle: THandle,
    descriptor: TDescriptor,
    previousDescriptor: TDescriptor
  ): THandle {
    if (descriptor.kind !== previousDescriptor.kind) {
      this.factoryFor(previousDescriptor.kind).dispose(handle);
      return this.create(descriptor);
    }
    return this.factoryFor(descriptor.kind).update(
      handle,
      descriptor,
      previousDescriptor
    ) as THandle;
  }

  public dispose(handle: THandle): void {
    this.factoryFor(handle.descriptor.kind).dispose(handle);
  }

  private factoryFor(kind: string): GalaxyObjectFactory {
    const factory = this.factories[kind];
    if (factory === undefined) {
      throw new MissingGalaxyObjectFactoryError(kind);
    }
    return factory;
  }
}
