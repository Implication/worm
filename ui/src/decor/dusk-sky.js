import { DUSK_SKY_STOPS } from "./dusk-tables.js";

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Build the static 16:9 twilight sky gradient with horizon glow, cirrus wisps, stars, and atmospheric crescent moon. */
export function createDuskSkyTexture(THREE) {
  if (typeof document === "undefined") return null;
  const W = 1024;
  const H = 576;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Base vertical twilight gradient (plum-indigo zenith -> dusty rose-peach horizon -> plum nadir).
  const gradient = ctx.createLinearGradient(0, 0, 0, H);
  for (const [offset, color] of DUSK_SKY_STOPS) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, W, H);

  // Smooth twilight vertical wash blending into the fogged mauve horizon so there is no hard stripe.
  const hazeWash = ctx.createLinearGradient(0, 0, 0, H * 0.28);
  hazeWash.addColorStop(0, "rgba(26, 15, 42, 0.22)");
  hazeWash.addColorStop(0.28, "rgba(48, 34, 68, 0.12)");
  hazeWash.addColorStop(0.50, "rgba(180, 146, 162, 0.20)");
  hazeWash.addColorStop(0.60, "rgba(166, 144, 158, 0.68)");
  hazeWash.addColorStop(0.76, "rgba(148, 128, 146, 0.92)");
  hazeWash.addColorStop(1, "rgba(139, 114, 136, 0.96)");
  ctx.fillStyle = hazeWash;
  ctx.fillRect(0, 0, W, H * 0.30);

  // Subtle cool-indigo deepening on the upper-left sky so the crescent moon sits in calm twilight.
  const coolSide = ctx.createLinearGradient(0, 0, W * 0.72, H * 0.18);
  coolSide.addColorStop(0, "rgba(20, 14, 38, 0.44)");
  coolSide.addColorStop(0.55, "rgba(38, 28, 58, 0.16)");
  coolSide.addColorStop(1, "rgba(38, 28, 58, 0)");
  ctx.fillStyle = coolSide;
  ctx.fillRect(0, 0, W, H * 0.24);

  // Warm dusty rose-peach sunset bloom along the right horizon band (softly feathered into mauve haze).
  const sunset = document.createElement("canvas");
  sunset.width = W;
  sunset.height = H;
  const sctx = sunset.getContext("2d");
  if (!sctx) return null;
  const horizontal = sctx.createLinearGradient(0, 0, W, 0);
  horizontal.addColorStop(0, "rgba(26, 13, 38, 0)");
  horizontal.addColorStop(0.38, "rgba(216, 143, 159, 0.04)");
  horizontal.addColorStop(0.68, "rgba(236, 156, 162, 0.24)");
  horizontal.addColorStop(0.88, "rgba(234, 174, 148, 0.40)");
  horizontal.addColorStop(1, "rgba(240, 184, 152, 0.50)");
  sctx.fillStyle = horizontal;
  sctx.fillRect(0, 0, W, H);
  sctx.globalCompositeOperation = "destination-in";
  const mask = sctx.createLinearGradient(0, 0, 0, H);
  mask.addColorStop(0, "rgba(0,0,0,0)");
  mask.addColorStop(0.05, "rgba(0,0,0,0.08)");
  mask.addColorStop(0.10, "rgba(0,0,0,0.52)");
  mask.addColorStop(0.135, "rgba(0,0,0,0.88)");
  mask.addColorStop(0.165, "rgba(0,0,0,0.34)");
  mask.addColorStop(0.21, "rgba(0,0,0,0)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  sctx.fillStyle = mask;
  sctx.fillRect(0, 0, W, H);
  ctx.drawImage(sunset, 0, 0);

  // Delicate drifting twilight cirrus wisps catching warm rose-peach light near the right horizon.
  const rnd = makeRng(25809);
  for (let i = 0; i < 20; i++) {
    const cx = rnd() * W;
    const cy = H * (0.045 + rnd() * 0.095);
    const rx = 64 + rnd() * 128;
    const ry = 3 + rnd() * 7;
    const warm = Math.max(0, Math.min(1, (cx / W - 0.35) / 0.65));
    const r = Math.round(145 + warm * 92);
    const g = Math.round(122 + warm * 50);
    const b = Math.round(154 + warm * 6);
    const alpha = 0.04 + warm * 0.07 + rnd() * 0.03;
    ctx.save();
    if (ctx.translate && ctx.scale) {
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const wg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      wg.addColorStop(0, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
      wg.addColorStop(0.55, `rgba(${r},${g},${b},${(alpha * 0.45).toFixed(3)})`);
      wg.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Moon anchor in the calm upper-left sky, cleanly above the fogged horizon cutoff (y~0.15).
  const moonCX = Math.round(W * 0.29);
  const moonCY = Math.round(H * 0.068);
  const moonDrawSize = 68;

  // Sparse pinpoint starlight scatter in the upper zenith, fading near the horizon glow and moon halo.
  for (let i = 0; i < 72; i++) {
    const sx = rnd() * W;
    const sy = Math.pow(rnd(), 1.45) * H * 0.115;
    const dMoon = Math.hypot(sx - moonCX, sy - moonCY);
    if (dMoon < 32) continue;
    const rightFade = 1 - Math.max(0, (sx / W - 0.55) / 0.45) * 0.65;
    const horizonFade = 1 - Math.max(0, (sy / (H * 0.115) - 0.45) / 0.55);
    const alpha = (0.16 + rnd() * 0.42) * rightFade * horizonFade;
    if (alpha < 0.05) continue;
    const sr = 0.55 + rnd() * 0.95;
    const tint = i % 5 === 0 ? "255,232,218" : i % 3 === 0 ? "226,220,255" : "248,244,255";
    ctx.fillStyle = `rgba(${tint},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Wide atmospheric moon halo + faint twilight earthshine glow painted underneath the crescent.
  const outerHalo = ctx.createRadialGradient(moonCX, moonCY, 5, moonCX, moonCY, 68);
  outerHalo.addColorStop(0, "rgba(255, 245, 228, 0.28)");
  outerHalo.addColorStop(0.24, "rgba(244, 224, 218, 0.15)");
  outerHalo.addColorStop(0.55, "rgba(182, 160, 198, 0.06)");
  outerHalo.addColorStop(1, "rgba(182, 160, 198, 0)");
  ctx.fillStyle = outerHalo;
  ctx.fillRect(moonCX - 72, moonCY - 72, 144, 144);

  const earthshine = ctx.createRadialGradient(moonCX + 1.5, moonCY - 1.5, 1.5, moonCX, moonCY, 13);
  earthshine.addColorStop(0, "rgba(168, 152, 196, 0.16)");
  earthshine.addColorStop(0.85, "rgba(146, 130, 178, 0.08)");
  earthshine.addColorStop(1, "rgba(146, 130, 178, 0)");
  ctx.fillStyle = earthshine;
  ctx.beginPath();
  ctx.arc(moonCX, moonCY, 12.5, 0, Math.PI * 2);
  ctx.fill();

  // Separate high-res moon canvas for a crisp, feathered crescent cutout (no flat sticker edges).
  const moon = document.createElement("canvas");
  moon.width = 160;
  moon.height = 160;
  const mctx = moon.getContext("2d");
  if (!mctx) return null;

  const halo = mctx.createRadialGradient(78, 82, 14, 80, 80, 74);
  halo.addColorStop(0, "rgba(255, 248, 232, 0.34)");
  halo.addColorStop(0.45, "rgba(244, 228, 220, 0.12)");
  halo.addColorStop(1, "rgba(244, 228, 220, 0)");
  mctx.fillStyle = halo;
  mctx.fillRect(0, 0, 160, 160);

  const litDisc = mctx.createRadialGradient(64, 96, 6, 80, 80, 34);
  litDisc.addColorStop(0, "#fffdf5");
  litDisc.addColorStop(0.55, "#f9ebd8");
  litDisc.addColorStop(1, "#dfd0dc");
  mctx.fillStyle = litDisc;
  mctx.beginPath();
  mctx.arc(80, 80, 28, 0, Math.PI * 2);
  mctx.fill();

  mctx.globalCompositeOperation = "destination-out";
  const cut = mctx.createRadialGradient(90, 68, 21, 90, 68, 27);
  cut.addColorStop(0, "rgba(0,0,0,1)");
  cut.addColorStop(0.84, "rgba(0,0,0,1)");
  cut.addColorStop(1, "rgba(0,0,0,0)");
  mctx.fillStyle = cut;
  mctx.beginPath();
  mctx.arc(90, 68, 27, 0, Math.PI * 2);
  mctx.fill();

  ctx.save();
  ctx.globalAlpha = 0.94;
  ctx.drawImage(moon, moonCX - moonDrawSize / 2, moonCY - moonDrawSize / 2, moonDrawSize, moonDrawSize);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  if (THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}
