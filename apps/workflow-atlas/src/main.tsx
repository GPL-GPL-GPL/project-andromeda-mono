import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { installDesignTokenVariables } from "./design-token-variables";
import "./styles.css";

installDesignTokenVariables();

const root = document.getElementById("root");
if (root === null) {
  throw new Error("Workflow Atlas root element is missing.");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
