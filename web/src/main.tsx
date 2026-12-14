import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startApp } from "./lib/store";
import { initTheme } from "./lib/theme";
import { initPhoneMedia } from "./lib/phoneMedia";
import "./styles.css";

initTheme();
initPhoneMedia();
startApp();

// Service Worker only where it is actually allowed (HTTPS with a trusted certificate).
// The app works fully without it; on plain HTTP this is skipped.
if (window.isSecureContext && "serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
