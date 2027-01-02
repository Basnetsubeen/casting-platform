/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/** Every text size can be scaled by --text-scale (see "Larger text" in app.css), whatever unit it was written in. */
const SIZE = /(?:clamp|min|max)\([^)]*\)|(?<![\w.-])[\d.]+(?:px|rem|vw|vh|vmin)/;
const textScale = {
  postcssPlugin: "text-scale",
  Declaration(d: { prop: string; value: string; parent?: { selector?: string } }) {
    // The page's own size would count twice, through rem. So would em, which follows its parent.
    if (!["font", "font-size"].includes(d.prop) || d.value.includes("--text-scale") || d.parent?.selector === "html") return;
    d.value = d.value.replace(SIZE, (size) => `calc(${size} * var(--text-scale, 1))`);
  },
};

export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [textScale] } },
  test: { environment: "jsdom" },
});
