export function build(ctx) {
  const { db } = ctx;
  const fx = 14.5, fz = -9.5;
  db(fx, -0.5, fz, 0.16, 5.4, 0.16, "#94a3b8");
  db(fx, 4.9, fz, 0.1, 0.24, 0.1, "#fbbf24", "#fbbf24", 1.2);
  const sw = 2.6, cx0 = fx - 0.1 - sw / 2;
  for (let i = 0; i < 7; i++) db(cx0, 4.66 - i * 0.19, fz, sw, 0.17, 0.07, i % 2 ? "#f8fafc" : "#dc2626");
  db(fx - 0.1 - sw + 0.55, 3.98, fz, 1.15, 0.77, 0.09, "#1d4ed8");
  for (const [dx, dy] of [[-0.3, 0.15], [0.1, -0.12], [-0.12, -0.22], [0.32, 0.18]]) db(fx - 0.1 - sw + 0.55 + dx, 4.36 + dy, fz + 0.06, 0.09, 0.09, 0.05, "#ffffff", "#ffffff", 0.8);
}

