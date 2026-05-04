import { Color, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";

import { materialRecipes } from "@andromeda/shared/design/material-recipes";
import { getColorDesignToken } from "@andromeda/shared/design/tokens";

import { DefaultRecipeMaterialFactory } from "./recipeMaterial";
import { setShadedTokenMaterialTime } from "./shadedTokenMaterial";

describe("DefaultRecipeMaterialFactory", () => {
  it("creates shader-backed recipe materials with token-derived uniforms", () => {
    const material = new DefaultRecipeMaterialFactory().createFromRecipe(
      materialRecipes.selectedProjectStar
    );

    expect(material).toBeInstanceOf(ShaderMaterial);

    const shaderMaterial = material as ShaderMaterial;
    const expectedBase = new Color(
      getColorDesignToken(materialRecipes.selectedProjectStar.baseColorToken).value
    );
    expect((shaderMaterial.uniforms.uBaseColor?.value as Color).getHex()).toBe(
      expectedBase.getHex()
    );
    expect(shaderMaterial.uniforms.uCoreColor).toBeDefined();
    expect(shaderMaterial.uniforms.uSurfaceDepth?.value).toBeGreaterThan(0);
    expect(shaderMaterial.uniforms.uBandFrequency?.value).toBeGreaterThan(0);
  });

  it("uses the recipe mist token for home planet shader detail", () => {
    const material = new DefaultRecipeMaterialFactory().createFromRecipe(
      materialRecipes.agentHomeCore
    ) as ShaderMaterial;

    const expectedMist = new Color(
      getColorDesignToken(materialRecipes.agentHomeCore.shaderUniformTokens.uMistColor).value
    );
    expect((material.uniforms.uMistColor?.value as Color).getHex()).toBe(
      expectedMist.getHex()
    );
  });

  it("advances shader time uniforms without requiring callers to know material shape", () => {
    const material = new DefaultRecipeMaterialFactory().createFromRecipe(
      materialRecipes.agentHomeCore
    );

    setShadedTokenMaterialTime(material, 12.5);

    expect((material as ShaderMaterial).uniforms.uTime?.value).toBe(12.5);
  });
});
