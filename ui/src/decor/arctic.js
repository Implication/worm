export function build(ctx) {
  const { db } = ctx;
  const peaks = [[-20, -17, 6, 9], [-13, -21, 5, 7], [-24, -11, 4.5, 6], [16, -15, 4, 5.5]];
  for (const [x, z, w, h] of peaks) {
    db(x, -0.5, z, w, h * 0.4, w, "#93b8d8");
    db(x, -0.5 + h * 0.4, z, w * 0.7, h * 0.34, w * 0.7, "#b9d7ee");
    db(x, -0.5 + h * 0.74, z, w * 0.44, h * 0.26, w * 0.44, "#e8f4fd");
  }
  // The Wall — long ice slab on the far side.
  db(-3, -0.5, -17.5, 15, 6.5, 2.4, "#a5c9e8");
  db(-3, 6, -17.5, 15.4, 0.5, 2.8, "#e8f4fd");
  for (const x of [-9, -3, 3]) db(x, 1, -16.2, 0.3, 4, 0.15, "#7dd3fc", "#7dd3fc", 0.8);
  for (const [x, z] of [[13, 10], [-13.5, 10.5], [16, -9]]) {
    db(x, -0.5, z, 1, 1.6, 1, "#cfe8fb");
    db(x, 1.1, z, 0.55, 1.1, 0.55, "#e8f4fd");
  }
}

