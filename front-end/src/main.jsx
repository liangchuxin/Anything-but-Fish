import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { retirePreviewWorker } from "./lib/retire-preview-worker.js";
import "./assets/fonts/chakra-petch/font.css";

retirePreviewWorker(navigator.serviceWorker)
  .catch((error) => {
    console.warn("The previous preview worker could not be removed.", error);
    return false;
  })
  .then((reload) => {
    if (reload) {
      window.location.reload();
      return;
    }
    createRoot(document.getElementById("root")).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
