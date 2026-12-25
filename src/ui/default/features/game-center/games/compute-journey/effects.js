// Fixed rendering programs. Content files may only choose a named effect.
export function createEffects() {
  const pi = Math.PI;
  const distanceTint = { value: 0 };
  function calmCity(r) {
    distanceTint.value = r;
  }
  function shadeCity(mat) {
    mat.onBeforeCompile = (s) => {
      s.uniforms.cityFade = distanceTint;
      s.fragmentShader =
        'uniform float cityFade;\n' +
        s.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
      float gray=dot(outgoingLight,vec3(.21,.72,.07));
      vec3 quiet=mix(outgoingLight,vec3(gray),.28)*.55+vec3(.006,.033,.043);
      outgoingLight=mix(outgoingLight,quiet,cityFade);
      #include <opaque_fragment>`,
        );
    };
    return mat;
  }
  const spin = { value: 0 };
  let start = -Infinity;
  function spinUp() {
    if (!globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches)
      start = performance.now();
  }
  function tickFan(now) {
    if (!Number.isFinite(start)) return false;
    const t = Math.min(1, Math.max(0, (now - start) / 3700));
    spin.value = pi * 2 * t * (2 - t);
    if (t === 1) {
      start = -Infinity;
      spin.value = 0;
    }
    return true;
  }
  function rotor(mat) {
    mat.onBeforeCompile = (s) => {
      s.uniforms.spin = spin;
      s.vertexShader =
        'uniform float spin;\n' +
        s.vertexShader
          .replace(
            '#include <beginnormal_vertex>',
            `#include <beginnormal_vertex>
        mat2 turn=mat2(cos(spin),sin(spin),-sin(spin),cos(spin));
        objectNormal.xz=turn*objectNormal.xz;`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
        transformed.xz=turn*transformed.xz;`,
          );
    };
    return mat;
  }
  function glazing(mat) {
    mat.onBeforeCompile = (s) => {
      s.vertexShader =
        'varying vec3 vPanel;\n' +
        s.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n vPanel = position;',
        );
      s.fragmentShader =
        'varying vec3 vPanel;\n' +
        s.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
    vec3 nw=inverseTransformDirection(normal,viewMatrix);
    float h=vPanel.y+0.5;
    float st=vPanel.x-vPanel.z*0.68-h*0.42;
    float sheen=1.-smoothstep(.02,.16,abs(st+.49));
    float slim=1.-smoothstep(.02,.043,abs(st+.713));
    outgoingLight=mix(outgoingLight*vec3(.36,.46,.58),outgoingLight*1.11+vec3(.044,.09,.106),smoothstep(.03,.96,h));
    outgoingLight+=vec3(.066,.102,.128)*(sheen+slim*.58);
    outgoingLight+=vec3(.019,.06,.085)*abs(nw.x);
    #include <opaque_fragment>`,
        );
    };
    return mat;
  }
  function use(mat, effect) {
    switch (effect) {
      case 'spin':
        rotor(mat);
        break;
      case 'glass':
        glazing(mat);
        break;
      case 'fade':
        shadeCity(mat);
        break;
      case 'facade': {
        glazing(mat);
        const hook = mat.onBeforeCompile;
        shadeCity(mat);
        const fade = mat.onBeforeCompile;
        mat.onBeforeCompile = (s) => {
          hook(s);
          fade(s);
        };
        mat.customProgramCacheKey = () => 'harborGlass';
        break;
      }
    }
  }
  return { use, spinUp, tickFan, calmCity };
}
