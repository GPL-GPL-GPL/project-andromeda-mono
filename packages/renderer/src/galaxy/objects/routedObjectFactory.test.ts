import { describe, expect, it } from "vitest";

import type {
  GalaxyObjectDescriptor,
  GalaxyObjectFactory,
  GalaxyObjectHandle
} from "./objectRegistry";
import {
  MissingGalaxyObjectFactoryError,
  RoutedGalaxyObjectFactory
} from "./routedObjectFactory";

type TestDescriptor = GalaxyObjectDescriptor<"alpha" | "beta", { readonly value: number }>;

interface TestHandle extends GalaxyObjectHandle<TestDescriptor> {
  readonly serial: number;
}

class RecordingFactory implements GalaxyObjectFactory<TestDescriptor, TestHandle> {
  public readonly created: TestDescriptor[] = [];
  public readonly updated: TestDescriptor[] = [];
  public readonly disposed: TestHandle[] = [];
  private nextSerial = 1;

  public create(descriptor: TestDescriptor): TestHandle {
    this.created.push(descriptor);
    return { id: descriptor.id, descriptor, serial: this.nextSerial++ };
  }

  public update(handle: TestHandle, descriptor: TestDescriptor): TestHandle {
    this.updated.push(descriptor);
    return { ...handle, descriptor };
  }

  public dispose(handle: TestHandle): void {
    this.disposed.push(handle);
  }
}

function descriptor(
  id: string,
  kind: TestDescriptor["kind"],
  value: number
): TestDescriptor {
  return { id, kind, state: { value } };
}

describe("RoutedGalaxyObjectFactory", () => {
  it("routes create/update/dispose to the descriptor kind factory", () => {
    const alpha = new RecordingFactory();
    const beta = new RecordingFactory();
    const factory = new RoutedGalaxyObjectFactory<TestDescriptor, TestHandle>({
      alpha,
      beta
    });

    const created = factory.create(descriptor("one", "alpha", 1));
    const updated = factory.update(
      created,
      descriptor("one", "alpha", 2),
      created.descriptor
    );
    const converted = factory.update(
      updated,
      descriptor("one", "beta", 3),
      updated.descriptor
    );
    factory.dispose(converted);

    expect(alpha.created).toHaveLength(1);
    expect(alpha.updated).toHaveLength(1);
    expect(alpha.disposed).toEqual([updated]);
    expect(beta.created).toHaveLength(1);
    expect(beta.disposed).toEqual([converted]);
  });

  it("throws when no factory is registered for a kind", () => {
    const factory = new RoutedGalaxyObjectFactory<TestDescriptor, TestHandle>({});

    expect(() => factory.create(descriptor("one", "alpha", 1))).toThrow(
      MissingGalaxyObjectFactoryError
    );
  });
});
