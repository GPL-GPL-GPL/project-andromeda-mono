/// <reference types="vite/client" />
/// <reference types="react" />
/// <reference types="react-dom" />

declare global {
  interface Window {
    readonly andromeda: {
      readonly getEnvironment: () => Promise<unknown>;
    };
  }
}

export {};
