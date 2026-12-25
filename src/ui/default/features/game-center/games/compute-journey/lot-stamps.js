import * as T from 'three';

// The walking surface is at 0.277. Keep the print below the pawn base (0.28).
export function createLotStamps(scene, images, signal) {
  const plane = new T.PlaneGeometry(0.536, 0.536);
  plane.rotateX(-Math.PI / 2);
  const inks = new Map();
  const prints = new Map();
  function ink(name, color) {
    if (inks.has(name)) return inks.get(name);
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    function disk(radius, fill) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(128, 128, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    disk(126, color);
    disk(118, '#fffaf0');
    ctx.globalAlpha = 0.21;
    disk(110, color);
    ctx.globalAlpha = 1;
    ctx.setLineDash([8, 7]);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = color;
    ctx.stroke();
    const portrait = images.get(name);
    const k = 231 / Math.max(portrait.width, portrait.height);
    const w = k * portrait.width,
      h = k * portrait.height;
    ctx.drawImage(portrait, 128 - w / 2, 128 - h / 2, w, h);
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    const material = new T.MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    inks.set(name, material);
    return material;
  }
  signal.addEventListener(
    'abort',
    () => {
      for (const mesh of prints.values()) mesh.removeFromParent();
      plane.dispose();
      for (const material of inks.values()) {
        material.map.dispose();
        material.dispose();
      }
    },
    { once: true },
  );
  return (tile, owner, color) => {
    const mesh = prints.get(tile.id);
    if (!owner) {
      mesh?.removeFromParent();
      prints.delete(tile.id);
      return;
    }
    const material = ink(owner.name, color);
    if (mesh) {
      mesh.material = material;
      return mesh;
    }
    const print = new T.Mesh(plane, material);
    print.position.set(tile.x, 0.278, tile.z - 0.045);
    print.renderOrder = 2;
    prints.set(tile.id, print);
    scene.add(print);
    return print;
  };
}
