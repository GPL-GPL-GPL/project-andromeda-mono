import {
  BackSide,
  Color,
  DoubleSide,
  IcosahedronGeometry,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  type BufferGeometry,
  type Material,
  type Scene
} from "three";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { ProjectStar } from "@andromeda/shared/domain/types";

import type { DecorationSettings } from "../decorationSettings";
import type { GalaxyObjectFactory, GalaxyObjectHandle } from "./objectRegistry";
import type {
  SelectionHaloVisualDescriptor,
  TokenMaterialReference
} from "./visualObjectDescriptors";

export interface SelectionHaloObjectFactoryContext {
  readonly getScene: () => Scene | null;
  readonly getStar: (starId: string) => ProjectStar | undefined;
  readonly getDecorationSettings: () => DecorationSettings;
}

export interface SelectionHaloObjectHandle
  extends GalaxyObjectHandle<SelectionHaloVisualDescriptor> {
  readonly shellMesh: Mesh;
  readonly shellMaterial: MeshBasicMaterial;
  readonly ringMesh: Mesh;
  readonly ringMaterial: MeshBasicMaterial;
  ringInnerRadius: number;
  ringOuterRadius: number;
}

export class SelectionHaloObjectFactory
  implements GalaxyObjectFactory<SelectionHaloVisualDescriptor, SelectionHaloObjectHandle>
{
  public constructor(private readonly context: SelectionHaloObjectFactoryContext) {}

  public create(descriptor: SelectionHaloVisualDescriptor): SelectionHaloObjectHandle {
    const scene = this.requireScene();
    const star = this.requireStar(descriptor.state.starId);
    const radii = this.calculateRadii(star);

    const shellMaterial = this.createMaterial(descriptor.state.shellMaterial, BackSide);
    const shellMesh = new Mesh(new IcosahedronGeometry(1, 2), shellMaterial);
    shellMesh.scale.setScalar(radii.shellRadius);
    shellMesh.position.set(star.position.x, star.position.y, star.position.z);

    const ringMaterial = this.createMaterial(descriptor.state.ringMaterial, DoubleSide);
    const ringMesh = new Mesh(
      new RingGeometry(radii.ringInnerRadius, radii.ringOuterRadius, 64),
      ringMaterial
    );
    ringMesh.position.set(star.position.x, star.position.y, star.position.z);

    const handle: SelectionHaloObjectHandle = {
      id: descriptor.id,
      descriptor,
      shellMesh,
      shellMaterial,
      ringMesh,
      ringMaterial,
      ringInnerRadius: radii.ringInnerRadius,
      ringOuterRadius: radii.ringOuterRadius
    };

    scene.add(shellMesh);
    scene.add(ringMesh);

    return handle;
  }

  public update(
    handle: SelectionHaloObjectHandle,
    descriptor: SelectionHaloVisualDescriptor,
    previousDescriptor: SelectionHaloVisualDescriptor
  ): SelectionHaloObjectHandle {
    const nextHandle: SelectionHaloObjectHandle = { ...handle, descriptor };

    if (
      !isSameTokenMaterialReference(
        previousDescriptor.state.shellMaterial,
        descriptor.state.shellMaterial
      )
    ) {
      this.applyMaterial(nextHandle.shellMaterial, descriptor.state.shellMaterial);
    }
    if (
      !isSameTokenMaterialReference(
        previousDescriptor.state.ringMaterial,
        descriptor.state.ringMaterial
      )
    ) {
      this.applyMaterial(nextHandle.ringMaterial, descriptor.state.ringMaterial);
    }

    this.syncToCurrentStar(nextHandle);

    return nextHandle;
  }

  public dispose(handle: SelectionHaloObjectHandle): void {
    handle.shellMesh.removeFromParent();
    disposeGeometry(handle.shellMesh.geometry);
    disposeMaterial(handle.shellMaterial);

    handle.ringMesh.removeFromParent();
    disposeGeometry(handle.ringMesh.geometry);
    disposeMaterial(handle.ringMaterial);
  }

  public syncToCurrentStar(handle: SelectionHaloObjectHandle): void {
    const star = this.context.getStar(handle.descriptor.state.starId);
    if (star === undefined) {
      handle.shellMesh.visible = false;
      handle.ringMesh.visible = false;
      return;
    }

    handle.shellMesh.visible = true;
    handle.ringMesh.visible = true;
    const radii = this.calculateRadii(star);

    handle.shellMesh.scale.setScalar(radii.shellRadius);
    handle.shellMesh.position.set(star.position.x, star.position.y, star.position.z);
    handle.ringMesh.position.set(star.position.x, star.position.y, star.position.z);

    if (
      handle.ringInnerRadius !== radii.ringInnerRadius ||
      handle.ringOuterRadius !== radii.ringOuterRadius
    ) {
      disposeGeometry(handle.ringMesh.geometry);
      handle.ringMesh.geometry = new RingGeometry(
        radii.ringInnerRadius,
        radii.ringOuterRadius,
        64
      );
      handle.ringInnerRadius = radii.ringInnerRadius;
      handle.ringOuterRadius = radii.ringOuterRadius;
    }
  }

  public advance(handle: SelectionHaloObjectHandle, elapsedSeconds: number): void {
    handle.shellMaterial.opacity = 0.335 + Math.sin(elapsedSeconds * 1.2) * 0.085;
    handle.shellMesh.rotation.y = elapsedSeconds * 0.06;
    handle.ringMesh.rotation.z = elapsedSeconds * 0.6;
    handle.ringMesh.scale.setScalar(1 + Math.sin(elapsedSeconds * 2.4) * 0.06);
  }

  private requireScene(): Scene {
    const scene = this.context.getScene();
    if (scene === null) {
      throw new Error("SelectionHaloObjectFactory requires a mounted scene.");
    }
    return scene;
  }

  private requireStar(starId: string): ProjectStar {
    const star = this.context.getStar(starId);
    if (star === undefined) {
      throw new Error(`SelectionHaloObjectFactory could not resolve star: ${starId}`);
    }
    return star;
  }

  private createMaterial(
    reference: TokenMaterialReference,
    side: MeshBasicMaterial["side"]
  ): MeshBasicMaterial {
    return new MeshBasicMaterial({
      color: new Color(readDesignTokenValue(reference.baseColorToken)),
      transparent: reference.opacity < 1,
      opacity: reference.opacity,
      depthWrite: false,
      side
    });
  }

  private applyMaterial(
    material: MeshBasicMaterial,
    reference: TokenMaterialReference
  ): void {
    material.color.set(readDesignTokenValue(reference.baseColorToken));
    material.transparent = reference.opacity < 1;
    material.opacity = reference.opacity;
    material.needsUpdate = true;
  }

  private calculateRadii(star: ProjectStar): {
    readonly shellRadius: number;
    readonly ringInnerRadius: number;
    readonly ringOuterRadius: number;
  } {
    const baseRadius = star.radius > 0 ? star.radius : 1;
    const settings = this.context.getDecorationSettings();
    return {
      shellRadius: baseRadius * settings.haloShellMultiplier,
      ringInnerRadius: baseRadius * settings.haloRingInnerMultiplier,
      ringOuterRadius: baseRadius * settings.haloRingOuterMultiplier
    };
  }
}

export function isSelectionHaloObjectHandle(
  handle: GalaxyObjectHandle | undefined
): handle is SelectionHaloObjectHandle {
  return handle?.descriptor.kind === "selection-halo" && "shellMesh" in handle;
}

function disposeGeometry(geometry: BufferGeometry | null | undefined): void {
  if (geometry === null || geometry === undefined) {
    return;
  }
  geometry.dispose();
}

function disposeMaterial(material: Material | readonly Material[] | null | undefined): void {
  if (material === null || material === undefined) {
    return;
  }
  if (Array.isArray(material)) {
    const entries = material as readonly Material[];
    for (const entry of entries) {
      entry.dispose();
    }
    return;
  }
  (material as Material).dispose();
}

function isSameTokenMaterialReference(
  left: TokenMaterialReference,
  right: TokenMaterialReference
): boolean {
  return (
    left.baseColorToken === right.baseColorToken &&
    left.emissiveColorToken === right.emissiveColorToken &&
    left.opacity === right.opacity
  );
}
