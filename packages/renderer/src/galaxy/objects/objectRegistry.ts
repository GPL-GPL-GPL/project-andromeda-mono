export interface GalaxyObjectDescriptor<
  TObjectKind extends string = string,
  TObjectState extends object = Record<string, unknown>
> {
  readonly id: string;
  readonly kind: TObjectKind;
  readonly state: Readonly<TObjectState>;
}

export interface GalaxyObjectHandle<
  TDescriptor extends GalaxyObjectDescriptor = GalaxyObjectDescriptor
> {
  readonly id: TDescriptor["id"];
  readonly descriptor: TDescriptor;
}

export interface GalaxyObjectFactory<
  TDescriptor extends GalaxyObjectDescriptor = GalaxyObjectDescriptor,
  THandle extends GalaxyObjectHandle<TDescriptor> = GalaxyObjectHandle<TDescriptor>
> {
  create(descriptor: TDescriptor): THandle;
  update(handle: THandle, descriptor: TDescriptor, previousDescriptor: TDescriptor): THandle;
  dispose(handle: THandle): void;
}

export interface GalaxyObjectRegistry<
  TDescriptor extends GalaxyObjectDescriptor = GalaxyObjectDescriptor,
  THandle extends GalaxyObjectHandle<TDescriptor> = GalaxyObjectHandle<TDescriptor>
> {
  reconcile(descriptors: readonly TDescriptor[]): readonly THandle[];
  list(): readonly THandle[];
  get(id: TDescriptor["id"]): THandle | undefined;
  disposeAll(): void;
}

export class DuplicateGalaxyObjectDescriptorIdError extends Error {
  public constructor(id: string) {
    super(`Duplicate galaxy object descriptor id: ${id}`);
    this.name = "DuplicateGalaxyObjectDescriptorIdError";
  }
}

export class DefaultGalaxyObjectRegistry<
  TDescriptor extends GalaxyObjectDescriptor = GalaxyObjectDescriptor,
  THandle extends GalaxyObjectHandle<TDescriptor> = GalaxyObjectHandle<TDescriptor>
> implements GalaxyObjectRegistry<TDescriptor, THandle> {
  private readonly handlesById = new Map<TDescriptor["id"], THandle>();
  private orderedIds: Array<TDescriptor["id"]> = [];

  public constructor(private readonly factory: GalaxyObjectFactory<TDescriptor, THandle>) {}

  public reconcile(descriptors: readonly TDescriptor[]): readonly THandle[] {
    this.assertUniqueDescriptorIds(descriptors);

    const nextHandlesById = new Map<TDescriptor["id"], THandle>();
    const nextOrderedIds: Array<TDescriptor["id"]> = [];

    for (const descriptor of descriptors) {
      const existingHandle = this.handlesById.get(descriptor.id);

      if (existingHandle === undefined) {
        nextHandlesById.set(descriptor.id, this.factory.create(descriptor));
      } else {
        nextHandlesById.set(
          descriptor.id,
          this.factory.update(existingHandle, descriptor, existingHandle.descriptor)
        );
      }

      nextOrderedIds.push(descriptor.id);
    }

    for (const [id, handle] of this.handlesById) {
      if (!nextHandlesById.has(id)) {
        this.factory.dispose(handle);
      }
    }

    this.handlesById.clear();
    for (const [id, handle] of nextHandlesById) {
      this.handlesById.set(id, handle);
    }
    this.orderedIds = nextOrderedIds;

    return this.list();
  }

  public list(): readonly THandle[] {
    return this.orderedIds.map((id) => this.handlesById.get(id)).filter(this.isHandle);
  }

  public get(id: TDescriptor["id"]): THandle | undefined {
    return this.handlesById.get(id);
  }

  public disposeAll(): void {
    for (const id of this.orderedIds) {
      const handle = this.handlesById.get(id);
      if (handle !== undefined) {
        this.factory.dispose(handle);
      }
    }

    this.handlesById.clear();
    this.orderedIds = [];
  }

  private assertUniqueDescriptorIds(descriptors: readonly TDescriptor[]): void {
    const seenIds = new Set<TDescriptor["id"]>();

    for (const descriptor of descriptors) {
      if (seenIds.has(descriptor.id)) {
        throw new DuplicateGalaxyObjectDescriptorIdError(descriptor.id);
      }

      seenIds.add(descriptor.id);
    }
  }

  private isHandle(handle: THandle | undefined): handle is THandle {
    return handle !== undefined;
  }
}
