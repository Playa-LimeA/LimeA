import { Color, MathUtils, Vector4 } from 'three';
import { roleColors } from './role-colors.ts';

function swatch(name) {
  const ink = new Color(name ? roleColors(name).ink : '#9ca7b3');
  const paper = new Color(name ? roleColors(name).paper : '#eaedf0');
  const mix = (x) => paper.clone().lerp(ink, x);
  // The transparent circuit decal includes a warm outline and darker numbers.
  // Multiply the original ink in linear space, leaving its alpha/UVs untouched.
  const base = new Color('#efdbac');
  const trace = name ? mix(0.82) : new Color('#acb6c0');
  return {
    ink,
    face: name ? mix(0.48) : paper,
    rim: ink.clone().multiplyScalar(0.68),
    band: ink.clone().multiplyScalar(0.48),
    trace: new Color(trace.r / base.r, trace.g / base.g, trace.b / base.b),
    yard: name ? mix(0.72) : new Color('#bbc4cd'),
    edge: name ? mix(0.13) : new Color('#f4f5f6'),
    panels: mix(0.36),
    glass: ink.clone().lerp(new Color('#27354d'), 0.42),
    display: mix(0.27),
  };
}

// The verified V12–V14 packs batch many properties (and headquarters) into
// one mesh. Index the anchor points of the baked paving once, not per frame.
const point = (x, y, z) => [x, y, z].map((v) => Math.round(v * 1000)).join(',');
function paving(root, lots) {
  const anchors = new Map();
  const parts = new Map();
  for (const { id, x, z, lx, lz } of lots) {
    const target = [];
    parts.set(id, target);
    function at(key, y, px = x, pz = z) {
      anchors.set(point(px, y, pz), { key, target });
    }
    at('rim', 0.127);
    at('face', 0.198);
    at('trace', 0.277);
    at('ink', 0.141, x, z + 0.509);
    const sx = x + (lx - x) * 0.353;
    const sz = z + (lz - z) * 0.353;
    at('band', 0.273, sx, sz);
    at('ink', 0.291, sx, sz);
    at('edge', 0.096, lx, lz);
    at('yard', 0.14, lx, lz);
  }
  root.traverse((mesh) => {
    if (!mesh.instanceColor) return;
    const a = mesh.instanceMatrix.array;
    for (let i = 0; i < mesh.count; i++) {
      const j = i * 16 + 12;
      const anchor = anchors.get(point(a[j], a[j + 1], a[j + 2]));
      if (anchor) anchor.target.push({ mesh, i, key: anchor.key });
    }
  });
  return parts;
}

function tintInstances(group, paint) {
  const color = new Color();
  group.traverse((mesh) => {
    if (!mesh.instanceColor) return;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getColorAt(i, color);
      const replacement = paint.get(color.getHex());
      if (replacement) {
        mesh.setColorAt(i, replacement);
        mesh.instanceColor.needsUpdate = true;
      }
    }
  });
}

// Called on a freshly rebuilt model. Preserve the dark racks, copper contacts,
// indicator lamps, cooling blades, structural highlights and greenery.
function machine(block, tile, palette) {
  if (!tile.level) {
    tintInstances(block, new Map([[0xeffad6, palette.edge]]));
    return;
  }
  const tone = new Color(tile.tone);
  const paint = new Map([
    [tone.getHex(), palette.ink],
    [tone.clone().multiplyScalar(0.67).getHex(), palette.rim],
    [0xf9fcf5, palette.panels],
    [0x557987, palette.glass],
    [0x59899b, palette.glass],
    [0x53a2c1, palette.glass],
    [0x236576, palette.band],
    [0x285473, palette.band],
    [0x90ece9, palette.display],
    [0x53dce8, palette.ink],
    [0x24bcca, palette.ink],
  ]);
  tintInstances(block, paint);
}

// The slab and its rear pad are in separate, shared batches. Keep the final
// owner colour in instanceColor. Only the selected instance reveals it in a
// circle, in board units, even on plots where the machine is to one side.
function inkFront(mesh) {
  const front = { value: new Vector4(0, 0, 0, -1) };
  const blank = { value: new Color() };
  const accent = { value: new Color() };
  mesh.material = mesh.material.clone();
  mesh.material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { front, blank, accent });
    const fields = 'uniform vec4 front; varying vec3 vInk;\n';
    shader.vertexShader =
      fields +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
       vInk.xy = (instanceMatrix * vec4(transformed,1.)).xz - front.xy;
       vInk.z = float(gl_InstanceID) == front.w ? 1. : 0.;`,
      );
    shader.fragmentShader =
      fields +
      'uniform vec3 blank, accent;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
       if (vInk.z > .5) {
         float d = length(vInk.xy) - front.z;
         vec3 ink = mix(diffuseColor.rgb, accent, .8 * smoothstep(-.115, -.025, d));
         ink = mix(ink, vec3(1., .93, .69), .95 * (1. - smoothstep(.004, .016, abs(d))));
         diffuseColor.rgb = mix(ink, blank, smoothstep(.005, .025, d));
       }`,
      );
  };
  return { front, blank, accent };
}

export function createLotColors(root, lots) {
  const parts = paving(root, lots);
  const neutral = swatch();
  const palettes = new Map([[undefined, neutral]]);
  const fronts = new Map();
  for (const pieces of parts.values()) {
    for (const { mesh, key } of pieces) {
      if ((key === 'face' || key === 'yard') && !fronts.has(mesh)) fronts.set(mesh, inkFront(mesh));
    }
  }
  function paint(tile, block, name) {
    if (!palettes.has(name)) palettes.set(name, swatch(name));
    const palette = palettes.get(name);
    for (const { mesh, i, key } of parts.get(tile.id)) {
      mesh.setColorAt(i, palette[key]);
      mesh.instanceColor.needsUpdate = true;
    }
    machine(block, tile, palette);
  }
  const color = new Color();
  function spread(tile, radius) {
    const palette = palettes.get(tile.ownerName);
    for (const { mesh, i, key } of parts.get(tile.id)) {
      if (key === 'face' || key === 'yard') {
        const { front, blank, accent } = fronts.get(mesh);
        front.value.set(tile.x, tile.z - 0.045, radius ?? 0, radius === undefined ? -1 : i);
        blank.value.copy(neutral[key]);
        accent.value.copy(palette.ink);
      } else {
        // Narrow trims and the transparent circuit decal follow the front.
        const at = key === 'edge' ? 1 : key === 'band' || key === 'ink' ? 0.39 : 0.5;
        const amount = radius === undefined ? 1 : MathUtils.smoothstep(radius, at - 0.1, at + 0.13);
        mesh.setColorAt(i, color.lerpColors(neutral[key], palette[key], amount));
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }
  return { paint, spread };
}

export function tintPawn(group, original, ink) {
  const color = new Color(ink);
  tintInstances(group, new Map([[new Color(original).getHex(), color]]));
  // Each pawn's portrait backing uses its own solid circle. Isolate it
  // even if a pack also uses that material in a static batch.
  const ring = group.children.at(-1).children[0];
  ring.material = ring.material.clone();
  ring.material.color.copy(color);
}
