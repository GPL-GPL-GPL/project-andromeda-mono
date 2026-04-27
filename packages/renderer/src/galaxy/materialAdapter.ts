import { Color, MeshStandardMaterial, type MeshStandardMaterialParameters } from "three";

import type { MaterialRecipe } from "@andromeda/shared/domain/types";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

export interface ShaderUniformValue {
  readonly value: Color | number;
}

export class ThreeMaterialRecipeAdapter {
  public toMeshStandardMaterialParameters(recipe: MaterialRecipe): MeshStandardMaterialParameters {
    const parameters: MeshStandardMaterialParameters = {
      color: this.resolveColor(recipe.baseColorToken),
      emissiveIntensity: recipe.glowIntensity,
      metalness: recipe.metalness,
      roughness: recipe.roughness,
      opacity: recipe.opacity,
      transparent: recipe.opacity < 1
    };

    if (recipe.emissiveColorToken !== null) {
      parameters.emissive = this.resolveColor(recipe.emissiveColorToken);
    }

    return parameters;
  }

  public createStandardMaterial(recipe: MaterialRecipe): MeshStandardMaterial {
    return new MeshStandardMaterial(this.toMeshStandardMaterialParameters(recipe));
  }

  public toShaderUniforms(recipe: MaterialRecipe): Readonly<Record<string, ShaderUniformValue>> {
    const colorUniforms = Object.fromEntries(
      Object.entries(recipe.shaderUniformTokens).map(([uniformName, tokenPath]) => [
        uniformName,
        { value: this.resolveColor(tokenPath) }
      ])
    );

    return {
      ...colorUniforms,
      uGlowIntensity: { value: recipe.glowIntensity },
      uOpacity: { value: recipe.opacity }
    };
  }

  private resolveColor(tokenPath: string): Color {
    return new Color(getColorDesignToken(tokenPath).value);
  }
}
