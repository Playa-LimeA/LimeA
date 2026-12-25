export function createStepPath(scene, data, node) {
  const marks = Array.from({ length: 7 }, () => {
    const group = node(data.step);
    for (const edge of group.children) edge.material = edge.material.clone();
    group.visible = false;
    scene.add(group);
    return group;
  });
  function clear() {
    for (const m of marks) m.visible = false;
  }
  function lay(route, from, count, direction = 1) {
    clear();
    for (let i = 0; i < count; i++) {
      const tile = route[(from + direction * (i + 1) + route.length) % route.length],
        group = marks[i];
      group.position.set(tile.x, 0, tile.z);
      group.children[0].material.color.set(i + 1 === count ? data.steps[0] : data.steps[1]);
      group.children[1].material.color.set(i + 1 === count ? data.steps[2] : data.steps[3]);
    }
  }
  function lightUp(count, progress, time, calm) {
    for (let i = 0; i < count; i++) {
      const m = marks[i];
      m.visible = i >= Math.floor(progress);
      if (!m.visible) continue;
      const fade = calm ? 1 : Math.max(0, Math.min(1, (time - i * 33) / 85));
      const pulse = calm ? 1 : 0.86 + 0.14 * Math.sin(time * 0.012 - i);
      for (const e of m.children) e.material.opacity = fade * pulse;
    }
  }
  return { clear, lay, lightUp };
}
