import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { installKeyboardHandling } from "./lib/softKeyboard";
import { installSquircles } from "./lib/squircle";
import { SieveProvider } from "./state.tsx";
import "./styles/fonts";
import "./styles/theme.css";
import "./styles/brand.css";

installKeyboardHandling();
installSquircles();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SieveProvider>
      <App />
    </SieveProvider>
  </StrictMode>,
);
