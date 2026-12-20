import { DUSK_SKY_STOPS } from "./dusk-tables.js";

/** Build the static, screen-space twilight gradient used only by DUSK arena view. */
export function createDuskSkyTexture(THREE) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  for (const [offset, color] of DUSK_SKY_STOPS) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const sunset = document.createElement("canvas");
  sunset.width = canvas.width;
  sunset.height = canvas.height;
  const sctx = sunset.getContext("2d");
  if (!sctx) return null;
  const horizontal = sctx.createLinearGradient(0, 0, sunset.width, 0);
  horizontal.addColorStop(0, "rgba(26,13,38,0)");
  horizontal.addColorStop(0.45, "rgba(253,164,175,0.04)");
  horizontal.addColorStop(0.78, "rgba(253,164,175,0.32)");
  horizontal.addColorStop(1, "rgba(251,191,36,0.58)");
  sctx.fillStyle = horizontal;
  sctx.fillRect(0, 0, sunset.width, sunset.height);
  sctx.globalCompositeOperation = "destination-in";
  const mask = sctx.createLinearGradient(0, 0, 0, sunset.height);
  mask.addColorStop(0, "rgba(0,0,0,0)");
  mask.addColorStop(0.08, "rgba(0,0,0,0.08)");
  mask.addColorStop(0.14, "rgba(0,0,0,0.85)");
  mask.addColorStop(0.22, "rgba(0,0,0,0.30)");
  mask.addColorStop(0.35, "rgba(0,0,0,0)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  sctx.fillStyle = mask;
  sctx.fillRect(0, 0, sunset.width, sunset.height);
  ctx.drawImage(sunset, 0, 0);

  const moon = document.createElement("canvas");
  moon.width = 64;
  moon.height = 64;
  const mctx = moon.getContext("2d");
  if (!mctx) return null;
  const halo = mctx.createRadialGradient(32, 32, 8, 32, 32, 31);
  halo.addColorStop(0, "rgba(253,244,214,0.24)");
  halo.addColorStop(1, "rgba(253,244,214,0)");
  mctx.fillStyle = halo;
  mctx.fillRect(0, 0, 64, 64);
  mctx.fillStyle = "#fff4d6";
  mctx.beginPath();
  mctx.arc(30, 32, 21, 0, Math.PI * 2);
  mctx.fill();
  mctx.globalCompositeOperation = "destination-out";
  mctx.beginPath();
  mctx.arc(40, 25, 20, 0, Math.PI * 2);
  mctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.92;
  ctx.drawImage(moon, 38, 50, 54, 54);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  if (THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}
