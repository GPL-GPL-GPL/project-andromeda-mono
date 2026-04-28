import { describe, expect, it } from "vitest";

import {
  DefaultGalaxyObjectRegistry,
  DuplicateGalaxyObjectDescriptorIdError,
  type GalaxyObjectDescriptor,
  type GalaxyObjectFactory,
  type GalaxyObjectHandle
} from "./objectRegistry";

type TestDescriptor = GalaxyObjectDescriptor<"test-object", { readonly value: number }>;

interface TestHandle extends GalaxyObjectHandle<TestDescriptor> {
  readonly serial: number;
}

class RecordingGalaxyObjectFactory implements GalaxyObjectFactory<TestDescriptor, TestHandle> {
  public readonly created: TestDescriptor[] = [];
  public readonly updated: Array<{
    readonly handle: TestHandle;
    readonly descriptor: TestDescriptor;
    readonly previousDescriptor: TestDescriptor;
  }> = [];
  public readonly disposed: TestHandle[] = [];

  private nextSerial = 1;

  public create(descriptor: TestDescriptor): TestHandle {
    this.created.push(descriptor);
    return { id: descriptor.id, descriptor, serial: this.nextSerial++ };
  }

  public update(
    handle: TestHandle,
    descriptor: TestDescriptor,
    previousDescriptor: TestDescriptor
  ): TestHandle {
    this.updated.push({ handle, descriptor, previousDescriptor });
    return { ...handle, descriptor };
  }

  public dispose(handle: TestHandle): void {
    this.disposed.push(handle);
  }
}

function descriptor(id: string, value: number): TestDescriptor {
  return { id, kind: "test-object", state: { value } };
}

describe("DefaultGalaxyObjectRegistry", () => {
  it("creates handles for new descriptors", () => {
    const factory = new RecordingGalaxyObjectFactory();
    const registry = new DefaultGalaxyObjectRegistry(factory);

    const handles = registry.reconcile([descriptor("alpha", 1), descriptor("beta", 2)]);

    expect(handles.map((handle) => handle.id)).toEqual(["alpha", "beta"]);
    expect(factory.created.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
    expect(factory.updated).toEqual([]);
    expect(factory.disposed).toEqual([]);
    expect(registry.get("alpha")?.descriptor.state.value).toBe(1);
  });

  it("updates retained descriptors without recreating handles", () => {
    const factory = new RecordingGalaxyObjectFactory();
    const registry = new DefaultGalaxyObjectRegistry(factory);

    const [initialHandle] = registry.reconcile([descriptor("alpha", 1)]);
    const [updatedHandle] = registry.reconcile([descriptor("alpha", 2)]);

    expect(factory.created).toHaveLength(1);
    expect(factory.updated).toHaveLength(1);
    expect(factory.updated[0]?.handle).toBe(initialHandle);
    expect(factory.updated[0]?.previousDescriptor.state.value).toBe(1);
    expect(updatedHandle?.serial).toBe(initialHandle?.serial);
    expect(updatedHandle?.descriptor.state.value).toBe(2);
    expect(factory.disposed).toEqual([]);
  });

  it("retains existing handles and disposes descriptors removed from the next diff", () => {
    const factory = new RecordingGalaxyObjectFactory();
    const registry = new DefaultGalaxyObjectRegistry(factory);

    const initialHandles = registry.reconcile([
      descriptor("alpha", 1),
      descriptor("beta", 2),
      descriptor("gamma", 3)
    ]);
    const nextHandles = registry.reconcile([descriptor("gamma", 4), descriptor("alpha", 5)]);

    expect(nextHandles.map((handle) => handle.id)).toEqual(["gamma", "alpha"]);
    expect(factory.created.map((entry) => entry.id)).toEqual(["alpha", "beta", "gamma"]);
    expect(factory.updated.map((entry) => entry.handle.id)).toEqual(["gamma", "alpha"]);
    expect(factory.disposed.map((handle) => handle.id)).toEqual(["beta"]);
    expect(registry.get("beta")).toBeUndefined();
    expect(registry.get("alpha")?.serial).toBe(initialHandles[0]?.serial);
    expect(registry.get("gamma")?.serial).toBe(initialHandles[2]?.serial);
  });

  it("disposes all retained handles on disposeAll", () => {
    const factory = new RecordingGalaxyObjectFactory();
    const registry = new DefaultGalaxyObjectRegistry(factory);

    registry.reconcile([descriptor("alpha", 1), descriptor("beta", 2)]);
    registry.disposeAll();

    expect(factory.disposed.map((handle) => handle.id)).toEqual(["alpha", "beta"]);
    expect(registry.list()).toEqual([]);
    expect(registry.get("alpha")).toBeUndefined();
  });

  it("rejects duplicate descriptor ids before mutating the registry", () => {
    const factory = new RecordingGalaxyObjectFactory();
    const registry = new DefaultGalaxyObjectRegistry(factory);

    registry.reconcile([descriptor("alpha", 1)]);

    expect(() =>
      registry.reconcile([descriptor("beta", 2), descriptor("beta", 3)])
    ).toThrow(DuplicateGalaxyObjectDescriptorIdError);
    expect(factory.created.map((entry) => entry.id)).toEqual(["alpha"]);
    expect(factory.updated).toEqual([]);
    expect(factory.disposed).toEqual([]);
    expect(registry.list().map((handle) => handle.id)).toEqual(["alpha"]);
  });
});
