import React from "react";
import ReactDOM from "react-dom/client";

import { App } from "./app/App";
import { installDesignTokenVariables } from "./styles/design-token-variables";

import "./styles/global.css";

installDesignTokenVariables();

const rootElement = document.getElementById("root");

if (rootElement === null) {
  throw new Error("Renderer root element was not found.");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
