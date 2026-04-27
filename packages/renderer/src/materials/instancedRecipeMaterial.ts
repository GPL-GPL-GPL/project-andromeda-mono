import {
  InstancedBufferAttribute,
  InstancedMesh,
  SphereGeometry,
  type BufferGeometry,
  type Material
} from "three";

import type { MaterialRecipe } from "@andromeda/shared/domain/types";

import {
  DefaultRecipeMaterialFactory,
  type RecipeMaterialFactory
} from "./recipeMaterial";

export type PerInstanceColorSlotPolicy = "shared" | "per-instance" | "per-batch";

export interface InstancedMaterialDescriptor {
  readonly capacity: number;
  readonly recipeId: string;
  readonly perInstanceColorSlotPolicy: PerInstanceColorSlotPolicy;
}

export interface InstancedRecipeMaterialFactory {
  createInstanced(
    descriptor: InstancedMaterialDescriptor,
    recipe: MaterialRecipe
  ): { readonly mesh: InstancedMesh; readonly material: Material };
  resize(mesh: InstancedMesh, capacity: number): void;
}

const DEFAULT_INSTANCE_GEOMETRY_RADIUS = 1;
const DEFAULT_INSTANCE_GEOMETRY_WIDTH_SEGMENTS = 16;
const DEFAULT_INSTANCE_GEOMETRY_HEIGHT_SEGMENTS = 12;

export class DefaultInstancedRecipeMaterialFactory implements InstancedRecipeMaterialFactory {
  private readonly baseMaterialFactory: RecipeMaterialFactory;
  private readonly geometryFactory: () => BufferGeometry;

  public constructor(
    baseMaterialFactory: RecipeMaterialFactory = new DefaultRecipeMaterialFactory(),
    geometryFactory: () => BufferGeometry = () =>
      new SphereGeometry(
        DEFAULT_INSTANCE_GEOMETRY_RADIUS,
        DEFAULT_INSTANCE_GEOMETRY_WIDTH_SEGMENTS,
        DEFAULT_INSTANCE_GEOMETRY_HEIGHT_SEGMENTS
      )
  ) {
    this.baseMaterialFactory = baseMaterialFactory;
    this.geometryFactory = geometryFactory;
  }

  public createInstanced(
    descriptor: InstancedMaterialDescriptor,
    recipe: MaterialRecipe
  ): { readonly mesh: InstancedMesh; readonly material: Material } {
    if (!Number.isFinite(descriptor.capacity) || descriptor.capacity < 0) {
      throw new Error(
        `InstancedRecipeMaterialFactory.createInstanced: capacity must be a non-negative finite number; got ${descriptor.capacity}.`
      );
    }

    const material = this.baseMaterialFactory.createFromRecipe(recipe);
    const geometry = this.geometryFactory();
    const capacity = Math.max(0, Math.floor(descriptor.capacity));
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = `instanced:${descriptor.recipeId}`;
    mesh.userData = {
      ...mesh.userData,
      recipeId: descriptor.recipeId,
      perInstanceColorSlotPolicy: descriptor.perInstanceColorSlotPolicy
    };
    mesh.count = 0;

    if (descriptor.perInstanceColorSlotPolicy === "per-instance") {
      this.installPerInstanceColor(mesh, capacity);
    }

    return { mesh, material };
  }

  public resize(mesh: InstancedMesh, capacity: number): void {
    if (!Number.isFinite(capacity) || capacity < 0) {
      throw new Error(
        `InstancedRecipeMaterialFactory.resize: capacity must be a non-negative finite number; got ${capacity}.`
      );
    }
    const nextCapacity = Math.max(0, Math.floor(capacity));
    const currentCapacity = mesh.instanceMatrix.count;

    if (nextCapacity === currentCapacity) {
      return;
    }

    const nextMatrixArray = new Float32Array(nextCapacity * 16);
    const previousMatrix = mesh.instanceMatrix.array as ArrayLike<number> & ArrayBufferView;
    const copyLength = Math.min(previousMatrix.length, nextMatrixArray.length);
    for (let index = 0; index < copyLength; index += 1) {
      const value = previousMatrix[index];
      nextMatrixArray[index] = value === undefined ? 0 : value;
    }
    mesh.instanceMatrix = new InstancedBufferAttribute(nextMatrixArray, 16);
    mesh.instanceMatrix.needsUpdate = true;

    const policy = (mesh.userData as { perInstanceColorSlotPolicy?: PerInstanceColorSlotPolicy })
      .perInstanceColorSlotPolicy;
    if (policy === "per-instance") {
      const nextColorArray = new Float32Array(nextCapacity * 3).fill(1);
      const previousColor = mesh.instanceColor;
      if (previousColor !== null) {
        const previousColorArray = previousColor.array as ArrayLike<number> & ArrayBufferView;
        const colorCopy = Math.min(previousColorArray.length, nextColorArray.length);
        for (let index = 0; index < colorCopy; index += 1) {
          const value = previousColorArray[index];
          nextColorArray[index] = value === undefined ? 1 : value;
        }
      }
      mesh.instanceColor = new InstancedBufferAttribute(nextColorArray, 3);
      mesh.instanceColor.needsUpdate = true;
    }

    if (mesh.count > nextCapacity) {
      mesh.count = nextCapacity;
    }
  }

  private installPerInstanceColor(mesh: InstancedMesh, capacity: number): void {
    const colorArray = new Float32Array(capacity * 3).fill(1);
    mesh.instanceColor = new InstancedBufferAttribute(colorArray, 3);
    mesh.instanceColor.needsUpdate = true;
  }
}
