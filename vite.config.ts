import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss(), cloudflare()],
});
