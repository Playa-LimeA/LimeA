import * as T from 'three';
const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
const step = 1 / 60,
  cycles = { junction: 13.8, walk: 11.5 },
  tau = Math.PI * 2;
function roadGraph(network, floats) {
  const lights = network.lights.map((l) => ({ ...l, wait: [0, 0], status: ['red', 'red'] }));
  const gates = network.gates.map((g) => ({
    group: g.group,
    light: lights[g.light],
    matrix: new T.Matrix4().fromArray(g.matrix),
  }));
  const lanes = network.lanes.map((r) => {
    const points = floats(r.points),
      speed = floats(r.speed),
      last = speed.length - 1;
    function at(s, out) {
      let i = 0,
        j = points.length / 4 - 1;
      while (i + 1 < j) {
        const mid = (i + j) >> 1;
        if (points[mid * 4 + 3] < s) i = mid;
        else j = mid;
      }
      i *= 4;
      j *= 4;
      const k = clamp((s - points[i + 3]) / (points[j + 3] - points[i + 3]), 0, 1);
      out.x = points[i] + (points[j] - points[i]) * k;
      out.y = points[i + 1] + (points[j + 1] - points[i + 1]) * k;
      out.z = points[i + 2] + (points[j + 2] - points[i + 2]) * k;
      return out;
    }
    return {
      id: r.id,
      len: r.len,
      signal: gates[r.signal],
      turn: r.turn,
      fraction: r.fraction,
      portal: r.portal,
      occupants: [],
      at,
      cap: (s) => speed[clamp(Math.round((s * last) / r.len), 0, last)],
    };
  });
  network.lanes.forEach((r, i) => {
    lanes[i].options = r.options.map((n) => lanes[n]);
    lanes[i].into = lanes[r.into];
  });
  return { lights, gates, lanes };
}
function changeLight(s, time) {
  const t = (time + s.phase) % (s.junction ? cycles.junction : cycles.walk);
  if (s.junction) {
    s.status[0] = t < 5.55 ? 'green' : t < 6.72 ? 'amber' : 'red';
    s.status[1] = t >= 7.62 && t < 11.59 ? 'green' : t >= 11.59 && t < 12.74 ? 'amber' : 'red';
  } else {
    s.status[0] = t < 6.58 ? 'green' : t < 7.7 ? 'amber' : 'red';
    s.status[1] = t >= 8.32 && t < 10.9 ? 'green' : 'red';
  }
  // If a slow vehicle has not cleared yet, extend the all-red interval.
  for (let i = 0; i < 2; i++) if (s.wait[1 - i] > 0) s.status[i] = 'red';
}
const choose = (v, road) => {
  if (road.into) return road.into;
  if (road.options.length === 1) return road.options[0];
  // A deterministic turn plan keeps a mix of through traffic and local trips.
  v.rng = (Math.imul(1664525, v.rng) + 1013904223) >>> 0;
  const turn = road.options[1];
  return v.rng / 4294967296 < turn.fraction ? turn : road.options[0];
};
function place(list, road, back, index, models) {
  const id = list.length,
    name = models[id % models.length];
  const k =
    (road.id[0] === 'i' ? 0.61 : 0.627) + (name === 'hatchback' ? 0.044 : 0) + 0.004 * (id % 4);
  const half = (name === 'hatchback' ? 0.41 : 0.472) * k;
  const v = {
    name,
    k,
    id,
    half,
    road,
    s: road.len - back,
    previous: null,
    next: null,
    spin: 0,
    speed: 0,
    rest: 0,
    rng: (Math.imul(id + 1, 2654435761) + 234121) >>> 0,
    cruise: 1.158 + 0.055 * ((id * 13) % 7),
    accel: 1.07 + (id % 5) * 0.081,
    committed: false,
    lock: null,
    braking: false,
    distance: 0,
    stops: 0,
    turns: 0,
  };
  v.next = choose(v, road);
  // The first bridge shot shows a through car followed by a right turn.
  if (road.id === '+west') v.next = road.options[index === 1 ? 1 : 0];
  v.speed = Math.min(v.cruise, road.cap(v.s), Math.sqrt(Math.max(0, 2 * (back - half - 0.09))));
  list.push(v);
}
function enter(v) {
  const prev = v.road;
  if (prev.signal) v.committed = false;
  if (v.next.turn) v.turns++;
  v.previous = prev;
  v.road = v.next;
  v.s -= prev.len;
  v.next = choose(v, v.road);
}
// The front axle and rear axle sample *adjacent* segments through the seam.
// This smooths steering and follows the grade at the bridge abutment.
function sample(v, ds, out) {
  const q = v.s + ds;
  if (q < 0 && v.previous && !v.previous.portal) return v.previous.at(v.previous.len + q, out);
  if (q > v.road.len && !v.road.portal) return v.next.at(q - v.road.len, out);
  return v.road.at(q, out);
}
const f = {},
  b = {};
function pose(v, p = {}) {
  sample(v, 0, p);
  sample(v, 0.242 * v.k, f);
  sample(v, -0.242 * v.k, b);
  const dx = f.x - b.x,
    dz = f.z - b.z,
    dy = f.y - b.y;
  p.a = Math.atan2(dx, dz);
  p.pitch = -Math.atan2(dy, Math.hypot(dx, dz));
  p.y = (f.y + b.y) * 0.5 + 0.0023;
  const turn = (p.x - b.x) * (f.z - p.z) - (p.z - b.z) * (f.x - p.x);
  p.steer = clamp(-turn * 70, -0.49, 0.49);
  const align = v.road.turn ? 0.038 : 0.33;
  p.x += (f.x + b.x - 2 * p.x) * align;
  p.z += (f.z + b.z - 2 * p.z) * align;
  return p;
}
function trafficWorld(network, floats) {
  const {
    seed,
    models,
    hubs: { radius: wheelRadius },
  } = network;
  const { lanes, lights, gates } = roadGraph(network, floats),
    cars = [];
  for (const road of lanes) seed[road.id]?.forEach((x, j) => place(cars, road, x, j, models));
  if (cars.length !== 54) throw Error('Fleet count ' + cars.length);
  let time = 0,
    carry = 0;
  for (const a of lights) changeLight(a, time);
  function tick() {
    time += step;
    for (const r of lanes) r.occupants.length = 0;
    for (const v of cars) v.road.occupants.push(v);
    for (const a of lights) changeLight(a, time);
    for (const v of cars) {
      const r = v.road,
        left = r.len - v.s,
        bar = left - v.half,
        g = r.signal;
      let cap = Math.min(v.cruise, r.cap(v.s)),
        limit = Infinity,
        hold = false;
      // Anticipate changes of curvature across segment boundaries.
      const slow = (lane) => Math.sqrt(lane.cap(0) ** 2 + 2 * 1.165 * left);
      cap = Math.min(cap, slow(v.next));
      if (g && !v.committed && bar < 2.5) {
        const signal = g.light.status[g.group];
        const committedAmber =
          signal === 'amber' && v.speed > 0.27 && bar < (v.speed * v.speed) / 3.22 + 0.021;
        let blocked = false;
        for (const other of v.next.into.occupants) {
          if (other.s - other.half < 2 * v.half + 0.24) {
            blocked = true;
            break;
          }
        }
        if ((signal !== 'green' && !committedAmber) || blocked) {
          limit = bar - 0.058;
          cap = Math.min(cap, Math.sqrt(2 * 1.54 * Math.max(0, limit)));
          hold = true;
        }
      }
      let front = Infinity,
        leader;
      function look(lane, base) {
        for (const o of lane.occupants) {
          if (o === v) continue;
          const d = base + o.s;
          if (d <= 0 || d >= front) continue;
          leader = o;
          front = d;
        }
      }
      look(r, -v.s);
      if (left < 3.6) {
        if (g) {
          // Until the fork has cleared, also follow vehicles that chose the other arm.
          for (const option of r.options) look(option, left);
          look(v.next.into, left + v.next.len);
        } else look(v.next, left);
      }
      if (leader && front < 3.46) {
        const free = front - v.half - leader.half - 0.158,
          lv = leader.speed;
        const safe = Math.sqrt(
          Math.max(0, lv * lv + 2 * 1.57 * Math.max(0, free - 0.205 * v.speed)),
        );
        cap = Math.min(cap, safe, Math.max(0, lv + (free - 0.375 * v.speed) * 1.45));
        limit = Math.min(limit, Math.max(0, free + 0.014));
        if (lv < 0.05 && free < 0.079) {
          cap = 0;
          hold = true;
        }
        if (v.speed < 0.024 && v.rest > 0.12 && free < 0.136) cap = 0;
      }
      let speed = clamp(cap, v.speed - 2.14 * step, v.speed + v.accel * step);
      if (speed < 0.023 && cap < 0.018) speed = 0;
      const dist = Math.max(0, Math.min(limit, (v.speed + speed) * 0.5 * step));
      if (dist < 0.00002 && limit < 0.001) speed = 0;
      if (g && !v.committed && bar <= dist + 1e-8) {
        v.committed = true;
        g.light.wait[g.group]++;
        v.lock = { g, remain: left + v.next.len + v.half + 0.039 };
      }
      const brake = (hold && speed < 0.16) || speed < v.speed - 0.012 || speed < 0.09;
      v.delta = dist;
      v.newSpeed = speed;
      v.braking = brake;
    }
    // Update all vehicles together, so results do not depend on array order.
    for (const v of cars) {
      v.speed = v.newSpeed;
      v.s += v.delta;
      v.distance += v.delta;
      v.spin = (v.spin + v.delta / (wheelRadius * v.k)) % tau;
      if (v.speed < 0.029) {
        v.rest += step;
        if (v.rest >= 0.18 && v.rest - step < 0.18) v.stops++;
      } else v.rest = 0;
      if (v.lock) {
        v.lock.remain -= v.delta;
        if (v.lock.remain <= 0) {
          const g = v.lock.g;
          g.light.wait[g.group]--;
          v.lock = null;
        }
      }
      if (v.s >= v.road.len) enter(v);
    }
  }
  function advance(dt) {
    carry += dt;
    while (carry >= step - 1e-9) {
      tick();
      carry -= step;
    }
  }
  return {
    lanes,
    lights,
    gates,
    cars,
    advance,
    tick,
    get time() {
      return time;
    },
  };
}
const pi = Math.PI,
  phases = ['red', 'amber', 'green'];
export function cityTraffic(data, assets) {
  const { network, lighting } = data;
  const { lamps: paint, hubs } = network;
  const colors = paint.on,
    wheelRadius = hubs.radius;
  const world = trafficWorld(network, assets.floats),
    { cars, gates } = world;
  const moving = new T.Scene();
  moving.add(new T.HemisphereLight(lighting.sky, lighting.ground, 1.84));
  const sun = new T.DirectionalLight(lighting.sun, 1.99);
  sun.position.set(-12, 25, 12);
  moving.add(sun);
  const meshes = data.moving.map(({ geo, mat, count }) => {
    const mesh = new T.InstancedMesh(assets.geometries[geo], assets.materials[mat], count);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    moving.add(mesh);
    return mesh;
  });
  const names = [...new Set(cars.map((c) => c.name))];
  const bodies = {};
  names.forEach((name, i) => {
    bodies[name] = meshes[i];
    cars.filter((c) => c.name === name).forEach((v, j) => (v.slot = j));
  });
  const [wheels, shadows, tail, beam, halo, lamps, glow] = meshes.slice(names.length);
  const base = new T.Object3D(),
    local = new T.Object3D(),
    rgb = new T.Color(),
    p = {};
  function attach(mesh, i, m, x, y, z, w = 1, h = 1, d = 1, ry = 0, rx = 0) {
    local.position.set(x, y, z);
    local.rotation.set(rx, ry, 0, 'YXZ');
    local.scale.set(w, h, d);
    local.updateMatrix();
    local.matrix.premultiply(m);
    mesh.setMatrixAt(i, local.matrix);
  }
  function update() {
    for (const [i, g] of gates.entries()) {
      const status = g.light.status[g.group];
      if (g.last === status) continue;
      g.last = status;
      const k = phases.indexOf(status);
      for (let j = 0; j < 3; j++) {
        attach(lamps, i * 3 + j, g.matrix, (j - 1) * 0.12, 0, 0.097, 0.094, 0.094, 0.041);
        lamps.setColorAt(i * 3 + j, rgb.setHex(j === k ? colors[j] : paint.off[j]));
      }
      attach(glow, i, g.matrix, (k - 1) * 0.12, 0, 0.115, 0.238, 0.238, 1);
      glow.setColorAt(i, rgb.setHex(colors[k]));
    }
    for (const v of cars) {
      pose(v, p);
      const { id: i, k, braking } = v,
        back = v.name === 'hatchback' ? -0.399 : -0.476,
        front = v.name === 'hatchback' ? 0.409 : 0.465;
      base.position.set(p.x, p.y, p.z);
      base.rotation.set(p.pitch, p.a, 0, 'YXZ');
      base.scale.setScalar(k);
      base.updateMatrix();
      const m = base.matrix;
      bodies[v.name].setMatrixAt(v.slot, m);
      attach(shadows, i * 2, m, 0, 0.006, 0, 0.628, 1, -back * 2.62);
      attach(shadows, i * 2 + 1, m, -0.068, 0.006, 0.071, 0.769, 1, -back * 2.875);
      for (let j = 0; j < 2; j++) {
        const s = j ? 1 : -1;
        // One shared left wheel. Turn the right one outward, reversing its
        // local roll axis to preserve the same running direction on both sides.
        const facing = s < 0 ? pi : 0,
          roll = s * v.spin;
        attach(
          wheels,
          4 * i + j,
          m,
          s * hubs.width,
          wheelRadius,
          hubs.front,
          1,
          1,
          1,
          p.steer + facing,
          roll,
        );
        attach(
          wheels,
          4 * i + 2 + j,
          m,
          s * hubs.width,
          wheelRadius,
          hubs.back,
          1,
          1,
          1,
          facing,
          roll,
        );
        attach(tail, i * 3 + j, m, s * 0.144, 0.154, back, 0.085, 0.048, 0.023);
        attach(beam, i * 2 + j, m, s * 0.142, 0.133, front, 0.084, 0.037, 0.013);
        attach(halo, i * 2 + j, m, s * 0.144, 0.157, back - 0.023, 0.189, 0.192, 1, pi, -0.72);
        beam.setColorAt(i * 2 + j, rgb.setHex(paint.head));
        tail.setColorAt(i * 3 + j, rgb.setHex(paint.brake[braking ? 0 : 1]));
        halo.setColorAt(i * 2 + j, rgb.setHex(braking ? paint.halo : 0x000000));
      }
      attach(tail, i * 3 + 2, m, 0, 0.193, back + 0.016, 0.122, 0.018, 0.021);
      tail.setColorAt(i * 3 + 2, rgb.setHex(paint.center[braking ? 0 : 1]));
    }
    for (const mesh of meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
  update();
  return {
    moving,
    world,
    step(dt) {
      world.advance(dt);
      update();
    },
  };
}
