import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

function PlaceholderApp() {
  return (
    <main
      style={{
        fontFamily: "system-ui, -apple-system, sans-serif",
        padding: "2rem",
        maxWidth: "42rem",
        margin: "0 auto",
        color: "#0f172a",
      }}
    >
      <h1>5-Moves-Ahead Conversation Planner</h1>
      <p>
        Offline-first persuasion and negotiation preparation — ready for
        dialogue tree, rehearsal, and local sync modules.
      </p>
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <PlaceholderApp />
    </StrictMode>
  );
}
