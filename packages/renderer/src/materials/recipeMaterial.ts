import type { Material } from "three";

import type { MaterialRecipe } from "@andromeda/shared/domain/types";

import { ThreeMaterialRecipeAdapter } from "../galaxy/materialAdapter";
import { createShadedTokenMaterial } from "./shadedTokenMaterial";

export interface RecipeMaterialFactory {
  createFromRecipe(recipe: MaterialRecipe): Material;
}

export class DefaultRecipeMaterialFactory implements RecipeMaterialFactory {
  private readonly adapter: ThreeMaterialRecipeAdapter;

  public constructor(adapter: ThreeMaterialRecipeAdapter = new ThreeMaterialRecipeAdapter()) {
    this.adapter = adapter;
  }

  public createFromRecipe(recipe: MaterialRecipe): Material {
    return createShadedTokenMaterial(recipe);
  }

  protected getAdapter(): ThreeMaterialRecipeAdapter {
    return this.adapter;
  }
}
