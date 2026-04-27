import { describe, expect, it } from "vitest";

import { flattenDesignTokens, getColorDesignToken } from "@andromeda/shared/design/tokens";
import { materialRecipes } from "@andromeda/shared/design/material-recipes";

describe("andromeda design tokens", () => {
  it("keeps token paths unique", () => {
    const tokenPaths = flattenDesignTokens().map((token) => token.path);
    const uniquePaths = new Set(tokenPaths);

    expect(uniquePaths.size).toBe(tokenPaths.length);
  });

  it("resolves every material recipe color through semantic tokens", () => {
    for (const recipe of Object.values(materialRecipes)) {
      expect(getColorDesignToken(recipe.baseColorToken).kind).toBe("color");

      if (recipe.emissiveColorToken !== null) {
        expect(getColorDesignToken(recipe.emissiveColorToken).kind).toBe("color");
      }

      for (const tokenPath of Object.values(recipe.shaderUniformTokens)) {
        expect(getColorDesignToken(tokenPath).kind).toBe("color");
      }
    }
  });
});
