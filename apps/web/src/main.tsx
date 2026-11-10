import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/colors_and_type.css";
import "./styles/components.css";
import "./styles/dark-theme-tokens.css";
import "./styles/apps-web-overrides.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
