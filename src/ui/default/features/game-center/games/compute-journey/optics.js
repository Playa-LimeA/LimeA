import * as T from 'three';
// A single depth-aware pass for the street view. The map view renders directly.
export function optics(renderer) {
  const size = new T.Vector2();
  const target = new T.WebGLRenderTarget(1, 1, {
    samples: 4,
    depthTexture: new T.DepthTexture(1, 1),
  });
  const scope = new T.Scene(),
    lens = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const uniforms = {
    color: { value: target.texture },
    depth: { value: target.depthTexture },
    pixel: { value: new T.Vector2() },
    clip: { value: new T.Vector2() },
    focus: { value: 1 },
    scale: { value: 1 },
    amount: { value: 1 },
  };
  const mat = new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: `varying vec2 pos;
    void main(){pos=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `varying vec2 pos;
    uniform sampler2D color,depth;
    uniform float scale,focus,amount;
    uniform vec2 clip,pixel;
    float distanceAt(vec2 p){
      float d=texture2D(depth,p).r;
      return clip.x*clip.y/(clip.y-(clip.y-clip.x)*d);
    }
    void main(){
      float eye=distanceAt(pos);
      float z=eye-focus;
      // Pairs on opposite sides of the center cancel the slope of a flat surface.
      float shade=0.;
      vec2 axis=vec2(.799,.601);
      mat2 spin=mat2(-.7374,.6755,-.6755,-.7374);
      float radius=clamp(.13*scale*focus/eye,3.,40.);
      for(int i=0;i<8;i++){
        axis=spin*axis;
        vec2 stepUV=axis*pixel*(1.+radius*(.086+.115*float(i)));
        vec2 dz=eye-vec2(distanceAt(pos+stepUV),distanceAt(pos-stepUV));
        vec2 delta=clamp(dz/length(stepUV/pixel)*scale,-1.6,1.6);
        vec2 weight=1.-smoothstep(vec2(.08),vec2(.39),abs(dz));
        shade+=max(0.,dot(delta,weight)-.14)*.125;
      }
      // Keep the pawn, plot faces and elevated GPU within the plane of sharp focus.
      float defocus=max(smoothstep(1.08,2.9,z),.55*smoothstep(1.74,3.,-z));
      float blur=defocus*min(4.,scale*.014)*amount;
      vec3 rgb=texture2D(color,pos).rgb;
      if(blur>.22){
        vec3 sum=rgb*2.;
        for(int i=0;i<12;i++){
          axis=spin*axis;
          vec2 uv=pos+axis*pixel*blur*sqrt((float(i)+1.)/12.);
          sum+=texture2D(color,uv).rgb;
        }
        rgb=sum/14.;
      }
      float occlusion=min(.56,shade*.475)*(1.-defocus*.72);
      rgb*=1.-occlusion*amount*vec3(1.,.87,.71);
      rgb=mix(rgb,rgb*vec3(1.035,1.016,1.012)+vec3(.001,.002,.003),amount);
      gl_FragColor=vec4(rgb,1.);
      #include <colorspace_fragment>
    }`,
  });
  scope.add(new T.Mesh(new T.PlaneGeometry(2, 2), mat));
  // Resolve the static miniature and its real depth only on a camera or scene
  // change. A traffic-only frame restores that depth before drawing moving
  // geometry. Buildings, rails and trees thus continue to occlude vehicles.
  const post = new T.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const copy = new T.Scene();
  const pass = new T.ShaderMaterial({
    depthTest: true,
    depthFunc: T.AlwaysDepth,
    depthWrite: true,
    uniforms: { rgb: { value: target.texture }, zmap: { value: target.depthTexture } },
    vertexShader: 'varying vec2 coord;void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `varying vec2 coord;
   uniform sampler2D rgb,zmap;
   void main(){
     gl_FragDepth=texture2D(zmap,coord).r;
     gl_FragColor=texture2D(rgb,coord);
     #include <colorspace_fragment>
   }`,
  });
  copy.add(new T.Mesh(new T.PlaneGeometry(2, 2), pass));
  function draw(moving, camera) {
    renderer.render(copy, lens);
    renderer.autoClear = false;
    renderer.render(moving, camera);
    renderer.autoClear = true;
  }
  function render(scene, camera, distance, view, amount, moving) {
    renderer.getDrawingBufferSize(size);
    target.setSize(size.x, size.y);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    if (amount >= 0.005) {
      post.setSize(size.x, size.y);
      uniforms.pixel.value.set(1 / size.x, 1 / size.y);
      uniforms.clip.value.set(camera.near, camera.far);
      uniforms.focus.value = distance;
      uniforms.scale.value = size.y / view;
      uniforms.amount.value = amount;
      renderer.setRenderTarget(post);
      renderer.render(scope, lens);
    }
    renderer.setRenderTarget(null);
    pass.uniforms.rgb.value = amount >= 0.005 ? post.texture : target.texture;
    draw(moving, camera);
  }
  return {
    draw,
    render,
    dispose() {
      target.dispose();
      post.dispose();
      mat.dispose();
      pass.dispose();
      scope.children[0].geometry.dispose();
      copy.children[0].geometry.dispose();
    },
  };
}
