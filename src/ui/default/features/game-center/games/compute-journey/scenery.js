import * as T from 'three';
function decode(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value).buffer;
  const str = atob(value),
    bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
  return bytes.buffer;
}
const floats = (value) => new Float32Array(decode(value));

export async function prepareImages(data) {
  const images = new Map();
  await Promise.all(
    [
      ...data.textures,
      ...(data.companyCards
        ? data.route.filter((t) => t.company?.avatar).map((t) => ({ name: t.company.avatar }))
        : []),
    ].map(async ({ name }) => {
      if (images.has(name)) return;
      const image = new globalThis.Image();
      images.set(name, image);
      image.src = data.images[name];
      await image.decode();
    }),
  );
  return images;
}

export function createScenery(data, images, effects) {
  const geometries = data.geometries.map(({ attributes, index }) => {
    const g = new T.BufferGeometry();
    for (const [name, [size, stream]] of Object.entries(attributes)) {
      g.setAttribute(name, new T.BufferAttribute(floats(stream), size));
    }
    if (index) g.setIndex(new T.BufferAttribute(new Uint32Array(decode(index)), 1));
    return g;
  });
  const textures = data.textures.map(
    ({ name, repeat, flipY, wrapS, wrapT, colorSpace, anisotropy }) => {
      const tex = new T.Texture(images.get(name));
      Object.assign(tex, { flipY, wrapS, wrapT, colorSpace, anisotropy });
      tex.repeat.fromArray(repeat);
      tex.needsUpdate = true;
      return tex;
    },
  );
  const materials = data.materials.map((m) => {
    const mat =
      m.kind === 'flat'
        ? new T.MeshBasicMaterial()
        : m.kind === 'gloss'
          ? new T.MeshPhongMaterial()
          : new T.MeshLambertMaterial();
    mat.color.fromArray(m.color);
    if (m.specular) {
      mat.specular.fromArray(m.specular);
      mat.shininess = m.shininess;
    }
    if (m.map !== null) mat.map = textures[m.map];
    for (const k of [
      'vertexColors',
      'side',
      'transparent',
      'opacity',
      'alphaTest',
      'depthWrite',
      'blending',
      'toneMapped',
    ])
      mat[k] = m[k];
    effects.use(mat, m.fx);
    return mat;
  });
  let near = true;
  function node(d) {
    let obj;
    if (d.geo === undefined) obj = new T.Group();
    else {
      const geo = geometries[d.geo],
        mat = materials[d.mat];
      if (d.instances) {
        const transforms = floats(d.instances);
        obj = new T.InstancedMesh(geo, mat, transforms.length / 16);
        obj.instanceMatrix.array.set(transforms);
        if (d.colors) obj.instanceColor = new T.InstancedBufferAttribute(floats(d.colors), 3);
      } else obj = new T.Mesh(geo, mat);
      obj.castShadow = d.cast;
      obj.receiveShadow = d.receive;
      obj.renderOrder = d.order;
      if (d.fine) obj.userData.fine = true;
      else if (d.low !== null) {
        obj.userData.low = geometries[d.low];
        obj.userData.high = geo;
      }
    }
    obj.matrix.fromArray(d.matrix).decompose(obj.position, obj.quaternion, obj.scale);
    for (const child of d.children) obj.add(node(child));
    return obj;
  }
  function detail(obj) {
    if (obj.userData.fine) obj.visible = near;
    if (obj.userData.high) obj.geometry = near ? obj.userData.high : obj.userData.low;
  }
  const root = node(data.static);
  const staticLots = new Map();
  for (const t of data.route) {
    if (t.kind !== 'lot' && !t.company) continue;
    const block = new T.Group();
    staticLots.set(t.id, block);
    root.add(block);
  }
  function rebuild(group, t) {
    group.traverse((obj) => {
      if (obj.isInstancedMesh) obj.dispose();
    });
    group.clear();
    const block = node(data.buildings[t.id + '-' + t.level]);
    block.traverse(detail);
    group.add(block);
  }
  function updateDetail(zoom) {
    if (near === zoom <= 0.56) return false;
    near = !near;
    root.traverse(detail);
    return true;
  }
  function dispose() {
    for (const o of [...materials, ...textures, ...geometries]) o.dispose();
  }
  return { root, staticLots, geometries, materials, node, updateDetail, rebuild, floats, dispose };
}

export function releaseScenes(...scenes) {
  const disposable = new Set();
  for (const scene of scenes)
    scene.traverse((obj) => {
      if (obj.isInstancedMesh) disposable.add(obj);
      if (obj.isLight && obj.shadow) disposable.add(obj.shadow);
      if (obj.geometry) disposable.add(obj.geometry);
      if (obj.material) disposable.add(obj.material);
    });
  for (const o of disposable) o.dispose();
}
