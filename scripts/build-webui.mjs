import { build } from "esbuild";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { manifest } from "../dist/src/webui/manifest.js";
const root = fileURLToPath(new URL("../", import.meta.url));
const output = await build({
  absWorkingDir: root,
  entryPoints: { index: "src/webui/index.tsx" },
  outdir: "dist/public",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  metafile: true,
  external: [
    "react",
    "react/*",
    "react-dom",
    "react-dom/*",
    "@pakka/webui-sdk",
    "@pakka/webui-sdk/*",
    "@astryxdesign/core/*",
    "@stylexjs/stylex",
    "@stylexjs/stylex/*",
  ],
  define: { "process.env.NODE_ENV": '"production"' },
});
const inputs = Object.keys(output.metafile.inputs);
if (
  inputs.some((path) =>
    /(?:node_modules\/(?:react(?:-dom)?|@earendil-works|@pakka\/agent)\/)/.test(
      path.replaceAll("\\", "/"),
    ),
  )
)
  throw Error(
    "Browser bundle contains execution dependencies or a duplicate renderer",
  );
await copyFile(
  new URL("../src/webui/dynamite.css", import.meta.url),
  new URL("../dist/public/dynamite.css", import.meta.url),
);
const manifestJson = JSON.stringify(manifest) + "\n";
await writeFile(
  new URL("../dist/manifest.json", import.meta.url),
  manifestJson,
);
await mkdir(new URL("../artifacts/", import.meta.url), { recursive: true });
await writeFile(
  new URL("../artifacts/webui-build.json", import.meta.url),
  JSON.stringify(
    {
      inputs,
      files: Object.keys(output.metafile.outputs),
      runtime: manifest.facets.webui.runtime,
    },
    null,
    2,
  ) + "\n",
);
