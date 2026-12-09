// JULY4 / NEWYEAR instanced voxel fireworks.
export function createFireworks(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor } = ctx;
    // ---- Fireworks (JULY4 / NEWYEAR): instanced voxel bursts over the far sky.
    const FW_BURSTS = 3, FW_PARTS = 26;
    const fwMat = new THREE.MeshBasicMaterial({ fog: false });
    const fw = new THREE.InstancedMesh(box, fwMat, FW_BURSTS * FW_PARTS);
    fw.frustumCulled = false;
    fw.count = 0;
    scene.add(fw);
    const FW_COLORS = ["#ef4444", "#f8fafc", "#3b82f6", "#fbbf24", "#f472b6", "#4ade80", "#fb923c"];
    const fwState = Array.from({ length: FW_BURSTS }, () => ({ t: 0, life: 1, cx: 0, cy: 12, cz: -14, color: "#ffffff", vs: [] }));

    function respawnBurst(b) {
      b.t = 0;
      b.life = 1 + Math.random() * 0.6;
      b.cx = -16 + Math.random() * 32;
      b.cy = 9 + Math.random() * 7;
      b.cz = -20 + Math.random() * 12;
      b.color = FW_COLORS[(Math.random() * FW_COLORS.length) | 0];
      b.vs = Array.from({ length: FW_PARTS }, () => {
        const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), sp = 2.4 + Math.random() * 2.4;
        return [Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp * 0.9, Math.sin(ph) * Math.sin(th) * sp];
      });
    }

    function updateFireworks(dt) {
      const on = game.env.theme === "JULY4" || game.env.theme === "NEWYEAR";
      fw.count = on ? FW_BURSTS * FW_PARTS : 0;
      if (!on) return;
      let i = 0;
      for (const b of fwState) {
        b.t += dt;
        if (b.t >= b.life || !b.vs.length) respawnBurst(b);
        const k = b.t / b.life;
        const s = Math.max(0.001, 0.26 * Math.min(1, b.t * 9) * (1 - k * k));
        tmpColor.set(b.color);
        for (let p = 0; p < FW_PARTS; p++) {
          const v = b.vs[p];
          dummy.position.set(b.cx + v[0] * b.t, b.cy + v[1] * b.t - 2.4 * b.t * b.t, b.cz + v[2] * b.t);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar(s);
          dummy.updateMatrix();
          fw.setMatrixAt(i, dummy.matrix);
          fw.setColorAt(i, tmpColor);
          i++;
        }
      }
      fw.instanceMatrix.needsUpdate = true;
      if (fw.instanceColor) fw.instanceColor.needsUpdate = true;
    }

  return { update: updateFireworks, mats: [fwMat] };
}
