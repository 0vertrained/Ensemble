import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import fontUrl from "@fontsource-variable/recursive/files/recursive-latin-full-normal.woff2?url";
import { App } from "./App.js";
import "./styles.css";

// One variable font carries every voice on the page: its MONO axis turns prose into code, and its CASL axis is
// what makes fresh writing look handwritten before it settles.
const face = document.createElement("style");
face.textContent = `@font-face{font-family:"Recursive";src:url("${fontUrl}") format("woff2");font-weight:300 1000;font-style:oblique 0deg 15deg;font-display:swap}`;
document.head.append(face);

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
