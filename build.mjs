import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

/** The browser test calls this too, with stand-ins for the AI, so it tests the same files that ship. */
export async function buildExtension(outdir, plugins = []) {
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: { background: "src/background.ts", panel: "src/panel/panel.ts" },
    bundle: true,
    splitting: true, // the PDF reader becomes a separate file, loaded only when a resume is opened
    chunkNames: "[name]",
    format: "esm",
    target: "chrome123",
    platform: "browser",
    legalComments: "none",
    logLevel: "warning",
    outdir,
    plugins,
  });
  cpSync("src/manifest.json", `${outdir}/manifest.json`);
  for (const file of ["panel.html", "panel.css"]) cpSync(`src/panel/${file}`, `${outdir}/${file}`);
  cpSync("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", `${outdir}/pdf.worker.min.mjs`);
  for (const size of [16, 32, 48, 128]) writeFileSync(`${outdir}/icon${size}.png`, icon(size));
}

// Older versions of Node do not know import.meta.main, and would build nothing without saying so.
if (Number(process.versions.node.split(".")[0]) < 25) throw new Error(`WhichDoor needs Node 25 or newer. You have ${process.versions.node}.`);

if (import.meta.main) {
  await buildExtension("dist");
  console.log("Built dist/. Load it from chrome://extensions with Developer mode on.");
}

/** A white door swung open in a lit doorway, on a dark blue tile. */
function icon(size) {
  const inside = (points, x, y) => points.reduce((hit, [x1, y1], i) => {
    const [x2, y2] = points.at(i - 1);
    return y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1 ? !hit : hit;
  }, false);
  const doorway = [[0.4, 0.16], [0.8, 0.16], [0.8, 0.84], [0.4, 0.84]];
  const leaf = [[0.46, 0.16], [0.18, 0.05], [0.18, 0.95], [0.46, 0.84]];
  const corner = 0.2;

  const colourAt = (x, y) => {
    const dx = Math.max(corner - x, x - (1 - corner), 0);
    const dy = Math.max(corner - y, y - (1 - corner), 0);
    if (Math.hypot(dx, dy) > corner) return [0, 0, 0, 0];
    if (inside(leaf, x, y)) return size > 16 && Math.hypot(x - 0.25, y - 0.52) < 0.035 ? [31, 48, 112, 255] : [255, 255, 255, 255];
    return inside(doorway, x, y) ? [255, 198, 61, 255] : [31, 48, 112, 255];
  };

  const samples = 8; // per pixel and direction, which smooths the slanted edges
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = [0];
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0, 0];
      for (let s = 0; s < samples ** 2; s++) {
        const [r, g, b, a] = colourAt((px + ((s % samples) + 0.5) / samples) / size, (py + (Math.floor(s / samples) + 0.5) / samples) / size);
        [r * a, g * a, b * a, a].forEach((value, i) => { sum[i] += value; });
      }
      const alpha = sum[3];
      row.push(...sum.slice(0, 3).map((value) => (alpha ? Math.round(value / alpha) : 0)), Math.round(alpha / samples ** 2));
    }
    rows.push(Buffer.from(row));
  }
  return png(size, Buffer.concat(rows));
}

function png(size, pixels) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
