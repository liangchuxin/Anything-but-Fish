import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { retirePreviewWorker } from "./lib/retire-preview-worker.js";
import "./assets/fonts/chakra-petch/font.css";

async function prepareGame() {
  if (import.meta.env.GAME_PREVIEW) {
    const { startGameMocks } = await import("./mocks/browser.js");
    return startGameMocks();
  }
  return retirePreviewWorker(navigator.serviceWorker).catch((error) => {
    console.warn("The previous preview worker could not be removed.", error);
    return false;
  });
}

prepareGame()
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
  }, (error) => {
    console.error(error);
    document.getElementById("root").textContent = "Unable to start the game preview. Please reload.";
  });
